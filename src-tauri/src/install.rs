// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 安装命令：把 `qcl-install` 的安装流程接到 IPC 上。
//!
//! 这里只做三件事：取上下文、转发进度、把结果整理成前端能直接显示的形状。
//! 真正的安装顺序与失败归类都在 `qcl_install` 里，因此那部分逻辑仍可在无 GUI
//! 的测试中验证。

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use qcl_core::version::VersionMeta;
use qcl_install::{
    InstallPhase, InstallProgress, VersionInstallOptions, fetch_loader_list, fetch_manifest,
    fetch_meta, fetch_profile, install_version, merge, resolve_libraries, resolve_version,
};
use qcl_java::JavaRequirement;
use qcl_net::HttpDownloader;
use qcl_platform::launch_context;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::AppState;

/// 进度事件名。前端 `listen` 同一个字符串。
pub const INSTALL_PROGRESS_EVENT: &str = "install-progress";

/// 本次安装实际使用的下载入口，缓存命中不计入。
#[derive(Debug, Clone, Serialize)]
pub struct DownloadUsage {
    source: Option<&'static str>,
    fallback: Option<&'static str>,
}

impl DownloadUsage {
    fn from_task(downloader: &HttpDownloader) -> Self {
        let usage = downloader.source_usage();
        Self {
            source: usage.label(),
            fallback: usage.fallback,
        }
    }
}

/// 安装进度事件负载。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallProgressEvent {
    /// `versionFiles` 或 `assets`。
    pub phase: &'static str,
    /// 已完成文件数（含跳过）。
    pub completed: usize,
    /// 该阶段文件总数。
    pub total: usize,
    /// 按文件数计算的百分比。
    pub percent: u32,
    /// 下载来源及最近一次切换原因。
    #[serde(flatten)]
    pub usage: DownloadUsage,
}

/// 安装结果摘要。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallSummary {
    /// 版本号。
    pub version: String,
    /// 版本文件计划数。
    pub files: usize,
    /// 实际下载数。
    pub downloaded: usize,
    /// 跳过数（已存在且校验通过）。
    pub skipped: usize,
    /// 资产对象数。
    pub assets: usize,
    /// 解压出的 natives 文件数。
    pub natives: usize,
    /// 下载来源及最近一次切换原因。
    #[serde(flatten)]
    pub usage: DownloadUsage,
}

/// 拉取版本元数据。安装与启动都要用，抽出来避免两处各写一遍。
///
/// 先看本地再回上游：加载器版本（如 `fabric-loader-0.20.1-26.3`）**不在官方清单里**，
/// 它是安装时合并出来的，合并结果已写进 `versions/<id>/<id>.json`。
/// 不先查本地的话，装完加载器版本会因为「清单里找不到这个版本」而启动失败。
pub(crate) async fn load_meta(
    downloader: &HttpDownloader,
    version: &str,
) -> Result<VersionMeta, String> {
    if let Some(meta) = read_local_meta(downloader.game_dir(), version) {
        return Ok(meta);
    }

    let manifest = fetch_manifest(downloader)
        .await
        .map_err(|error| error.to_string())?;
    let entry = resolve_version(&manifest, version).map_err(|error| error.to_string())?;
    fetch_meta(downloader, entry)
        .await
        .map_err(|error| error.to_string())
}

/// 读取本地已合并的版本元数据。文件不存在或损坏时返回 `None`，让调用方回上游。
fn read_local_meta(game_dir: &Path, version: &str) -> Option<VersionMeta> {
    qcl_install::read_meta(game_dir, version)
}

/// 把 Forge / NeoForge 版本 JSON 的 `inheritsFrom` 合并进来。
///
/// 安装器写出的那份只有 29 个库，没有 `assetIndex`、没有 `downloads`，游戏参数里也没有
/// `--username` 一类——这些都在原版版本里。不合并就直接启动，得到的是一条缺 88 个库、
/// 缺资产索引、缺玩家参数的命令。
async fn resolve_forge_meta(
    downloader: &HttpDownloader,
    meta: VersionMeta,
) -> Result<VersionMeta, String> {
    qcl_install::resolve_inherited(downloader, downloader.game_dir(), meta)
        .await
        .map_err(|error| format!("合并原版版本信息失败：{error}"))
}

/// 写入合并后的版本元数据。
fn write_local_meta(game_dir: &Path, meta: &VersionMeta) -> Result<(), String> {
    qcl_install::write_meta(game_dir, meta).map_err(|error| format!("写入版本元数据失败：{error}"))
}

/// 取版本元数据，可选叠加加载器。
///
/// `loader` 为 `None` 时就是原版。加载器版本会先拉取 Fabric 的增量 profile、
/// 补齐构件信息，再与原版合并，并把合并结果落盘——这样下次启动不必重新请求。
/// 加载器种类。IPC 传字符串，缺省（或无法识别）按 Fabric 处理——
/// 这个字段是后加的，之前的调用方只传版本号，含义就是 Fabric。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LoaderKind {
    Fabric,
    Forge(qcl_install::ForgeKind),
}

impl LoaderKind {
    pub(crate) fn parse(value: Option<&str>) -> Self {
        match value.map(str::trim).unwrap_or_default() {
            "" | "fabric" => Self::Fabric,
            other => match qcl_install::ForgeKind::parse(other) {
                Some(kind) => Self::Forge(kind),
                // 认不出来时退回 Fabric 而不是报错：旧客户端不传这个字段。
                None => Self::Fabric,
            },
        }
    }
}

/// 加载器安装要用的代理（`host:port`），来自设置里的「安装器代理」。
///
/// 现在只有 1.12.2 及更早的官方安装器真的需要它：1.13 起的 Forge / NeoForge
/// 走自研 processor 链，联网那一步（Mojang mappings）已经改走下载器与镜像。
pub(crate) fn install_proxy(settings: &crate::settings::Settings) -> Option<String> {
    settings
        .installer_proxy
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

/// 安装和启动共用手动指定的可执行文件。探测可能运行 java -version，移到阻塞线程。
pub(crate) async fn resolve_java(
    game_dir: &Path,
    settings: &crate::settings::Settings,
    requirement: JavaRequirement,
) -> Result<PathBuf, String> {
    let explicit = settings.java_path.clone();
    let managed = game_dir.join("runtime");
    tokio::task::spawn_blocking(move || {
        qcl_java::resolve_java(explicit.as_deref(), Some(&managed), requirement)
    })
    .await
    .map_err(|error| format!("探测 Java 失败：{error}"))?
    .map(|java| java.executable)
    .map_err(|error| error.to_string())
}

/// 已安装时只需检查文件，无需启动 JVM。
async fn resolve_installer_java(
    game_dir: &Path,
    settings: &crate::settings::Settings,
    vanilla: &VersionMeta,
    kind: qcl_install::ForgeKind,
    loader: &str,
) -> Result<Option<PathBuf>, String> {
    let id = qcl_install::forge_version_id(kind, &vanilla.id, loader);
    if read_local_meta(game_dir, &id).is_some() {
        return Ok(None);
    }
    let requirement = JavaRequirement::Installer(vanilla.required_java_major().unwrap_or(8));
    resolve_java(game_dir, settings, requirement)
        .await
        .map(Some)
        .map_err(|error| format!("安装 {} 失败：{error}", kind.display()))
}

pub(crate) async fn load_meta_with_loader(
    downloader: &HttpDownloader,
    version: &str,
    loader: Option<&str>,
    kind: LoaderKind,
    java: Option<&std::path::Path>,
    proxy: Option<&str>,
    loader_progress: Option<qcl_install::StepCallback<'_>>,
) -> Result<VersionMeta, String> {
    let Some(loader_version) = loader else {
        return load_meta(downloader, version).await;
    };

    // 旧版只缓存了合并后的 Fabric JSON，没有原版 JSON。合并结果已经包含
    // 父版本的全部启动信息，先读它，断网时也能用原有安装。
    if kind == LoaderKind::Fabric {
        let id = qcl_install::merged_version_id(version, loader_version);
        if let Some(meta) = read_local_meta(downloader.game_dir(), &id) {
            return Ok(meta);
        }
    }

    let parent = load_meta(downloader, version).await?;
    // Forge / NeoForge 的版本 JSON 是**安装器生成的**，不是我们从上游合并出来的。
    // 装过一次之后它就在 `versions/<id>/` 里，直接读。
    if let LoaderKind::Forge(kind) = kind {
        let id = qcl_install::forge_version_id(kind, &parent.id, loader_version);
        if let Some(meta) = read_local_meta(downloader.game_dir(), &id) {
            return resolve_forge_meta(downloader, meta).await;
        }

        let Some(java) = java else {
            return Err(format!(
                "{} {loader_version} 还没有安装，请先安装该加载器",
                kind.display()
            ));
        };

        let noop = |_: usize, _: usize| {};
        qcl_install::install_forge(
            downloader,
            kind,
            java,
            &parent.id,
            loader_version,
            downloader.game_dir(),
            qcl_install::InstallHooks {
                proxy,
                on_step: loader_progress.unwrap_or(&noop),
            },
        )
        .await
        .map_err(|error| format!("安装 {} 失败：{error}", kind.display()))?;

        let meta = read_local_meta(downloader.game_dir(), &id)
            .ok_or_else(|| format!("{} 安装器没有生成版本文件", kind.display()))?;
        return resolve_forge_meta(downloader, meta).await;
    }

    let profile = fetch_profile(downloader, &parent.id, loader_version)
        .await
        .map_err(|error| {
            // 这条错误曾经真实发生过：界面没恢复加载器种类，于是拿 Forge 的版本号
            // 去请求 Fabric 的 profile，上游回 400。提示一句比让用户猜有用。
            format!("获取 Fabric profile 失败：{error}（如果这个版本号是 Forge / NeoForge 的，说明加载器类型没对上）")
        })?;

    let libraries = resolve_libraries(downloader, &profile)
        .await
        .map_err(|error| format!("解析加载器依赖失败：{error}"))?;
    let merged = merge(&parent, &profile, libraries);

    write_local_meta(downloader.game_dir(), &merged)?;

    Ok(merged)
}

/// 安装指定版本，可选叠加加载器。
///
/// 幂等：已就绪的文件会被跳过，因此「启动前先调一次」也能起到修复作用。
#[tauri::command]
pub async fn install_game_version(
    app: AppHandle,
    state: tauri::State<'_, AppState>,
    version: String,
    loader: Option<String>,
    loader_kind: Option<String>,
) -> Result<InstallSummary, String> {
    let _directory = state.use_directory()?;
    let (downloader, game_dir) = state.context()?;
    let downloader = Arc::new(downloader.for_install());

    let loader = loader.filter(|value| !value.trim().is_empty());
    let kind = LoaderKind::parse(loader_kind.as_deref());
    let settings = state.settings_snapshot()?;
    let proxy = install_proxy(&settings);
    // 加载器安装要跑 processor（独立 JVM，一步几秒到几十秒），没有反馈用户只能干等。
    // 单独一个 `loader` 阶段，按步骤数报百分比。
    let on_loader_step = |completed: usize, total: usize| {
        let percent = u32::try_from(completed * 100 / total.max(1)).unwrap_or(100);
        let _ = app.emit(
            INSTALL_PROGRESS_EVENT,
            InstallProgressEvent {
                phase: "loader",
                usage: DownloadUsage::from_task(&downloader),
                completed,
                total,
                percent,
            },
        );
    };

    // Forge / NeoForge 的 processor 要切分并给**原版 client jar** 打补丁，
    // 而那个 jar 本来是由下面的 `install_with_progress` 下载的——顺序反了就会报
    // 「缺少原版 client jar」。所以装加载器之前，先把原版文件备齐。
    let java = match (kind, loader.as_deref()) {
        (LoaderKind::Forge(forge), Some(loader)) => {
            let vanilla = load_meta(&downloader, &version).await?;
            let java =
                resolve_installer_java(&game_dir, &settings, &vanilla, forge, loader).await?;
            ensure_vanilla_ready(&app, &downloader, &vanilla).await?;
            java
        }
        _ => None,
    };

    let meta = load_meta_with_loader(
        &downloader,
        &version,
        loader.as_deref(),
        kind,
        java.as_deref(),
        proxy.as_deref(),
        Some(&on_loader_step),
    )
    .await?;
    let options = VersionInstallOptions::for_version(&meta.id);

    let report = install_with_progress(&app, &downloader, &meta, &options).await?;

    Ok(InstallSummary {
        version: meta.id,
        usage: DownloadUsage::from_task(&downloader),
        files: report.planned_files,
        downloaded: report.downloaded,
        skipped: report.skipped,
        assets: report.assets.objects,
        natives: report.natives.extracted,
    })
}

/// 确保原版文件已就绪——加载器安装的前置条件。
///
/// Forge / NeoForge 的 processor 要切分并给**原版 client jar** 打补丁。那个 jar 由
/// [`install_with_progress`] 下载，而加载器安装排在它前面，于是第一次装加载器必然
/// 报「缺少原版 client jar」，用户只能自己去点一次「安装/检查文件」再回来。
/// 旧版本可能已装好 jar 却没保存 JSON。先补齐原始 JSON，再检查 jar。
async fn ensure_vanilla_ready(
    app: &AppHandle,
    downloader: &Arc<HttpDownloader>,
    meta: &VersionMeta,
) -> Result<(), String> {
    if let Some(client) = meta.downloads.as_ref().and_then(|d| d.client.as_ref())
        && downloader
            .verify_file(&format!("versions/{0}/{0}.jar", meta.id), &client.sha1)
            .await
    {
        return Ok(());
    }

    let options = VersionInstallOptions::for_version(&meta.id);
    install_with_progress(app, downloader, meta, &options).await?;
    Ok(())
}

/// 安装并向前端推送进度，启动前也用来补齐缺失文件。
pub(crate) async fn install_with_progress(
    app: &AppHandle,
    downloader: &Arc<HttpDownloader>,
    meta: &VersionMeta,
    options: &VersionInstallOptions,
) -> Result<qcl_install::VersionInstallReport, String> {
    // 进度事件按 1% 粒度节流：5147 个资产对象逐个 emit 会把 IPC 淹掉，
    // 而界面上的进度条只需要 1% 的精度。
    let last = Arc::new(Mutex::new((None::<InstallPhase>, u32::MAX)));
    // 全部命中缓存时这次调用只持续几百毫秒（只是逐个 stat 一遍），进度条闪一下
    // 比不显示更烦人——尤其是「启动前补齐文件」这条路径，每次启动都会走。
    // 真有下载时会自然跨过这个窗口。
    let started = std::time::Instant::now();
    let handle = app.clone();
    let task = Arc::clone(downloader);
    let progress = move |InstallProgress { phase, progress }| {
        if started.elapsed() < std::time::Duration::from_millis(300) {
            return;
        }

        let percent = (progress.completed_files * 100)
            .checked_div(progress.total_files)
            .unwrap_or(100) as u32;

        {
            let mut last = match last.lock() {
                Ok(last) => last,
                // 锁中毒说明前一次回调 panic 了，此处不再放大问题。
                Err(_) => return,
            };
            if last.0 != Some(phase) {
                *last = (Some(phase), u32::MAX);
            }
            if last.1 == percent {
                return;
            }
            last.1 = percent;
        }

        let _ = handle.emit(
            INSTALL_PROGRESS_EVENT,
            InstallProgressEvent {
                usage: DownloadUsage::from_task(&task),
                phase: match phase {
                    InstallPhase::VersionFiles => "versionFiles",
                    InstallPhase::Assets => "assets",
                },
                completed: progress.completed_files,
                total: progress.total_files,
                percent,
            },
        );
    };

    install_version(
        Arc::clone(downloader),
        meta,
        &launch_context(),
        options,
        progress,
    )
    .await
    .map_err(|error| error.to_string())
}

/// 一个可选的加载器版本，供界面下拉选择。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoaderOption {
    /// 加载器版本号，如 `0.20.1`。
    pub version: String,
    /// 是否为稳定版。
    pub stable: bool,
}

/// 可选的加载器版本上限。
///
/// Fabric 对一个游戏版本会列出上百个 loader 版本，全塞进下拉框既难选也浪费 IPC。
/// 上游按新到旧返回，取前若干个足够覆盖实际需要。
const MAX_LOADER_OPTIONS: usize = 30;

/// 列出某个游戏版本可用的 Fabric 加载器版本。
#[tauri::command]
pub async fn list_loaders(
    state: tauri::State<'_, AppState>,
    version: String,
    loader_kind: Option<String>,
) -> Result<Vec<LoaderOption>, String> {
    let (downloader, _game_dir) = state.context()?;

    let loaders = match LoaderKind::parse(loader_kind.as_deref()) {
        LoaderKind::Fabric => fetch_loader_list(&downloader, &version)
            .await
            .map_err(|error| format!("获取 Fabric 列表失败：{error}"))?,
        LoaderKind::Forge(kind) => qcl_install::fetch_forge_versions(&downloader, kind, &version)
            .await
            .map_err(|error| format!("获取 {} 列表失败：{error}", kind.display()))?,
    };

    Ok(loaders
        .into_iter()
        .take(MAX_LOADER_OPTIONS)
        .map(|loader| LoaderOption {
            version: loader.version,
            stable: loader.stable,
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::{load_meta, read_local_meta, write_local_meta};
    use qcl_core::version::VersionMeta;
    use qcl_net::HttpDownloader;
    use tempfile::TempDir;

    /// 造一份最小的合并结果：只要能区分 id 即可，字段内容不重要。
    fn merged_meta(id: &str) -> VersionMeta {
        let raw = r#"{
            "id": "__ID__",
            "type": "release",
            "mainClass": "net.fabricmc.loader.impl.launch.knot.KnotClient",
            "releaseTime": "2026-09-15T11:23:02+00:00",
            "time": "2026-09-15T11:23:02+00:00",
            "libraries": [],
            "arguments": { "game": [], "jvm": [] }
        }"#
        .replace("__ID__", id);

        serde_json::from_str(&raw).expect("夹具应可解析")
    }

    #[test]
    fn local_meta_roundtrip() {
        let dir = TempDir::new().expect("临时目录");
        let meta = merged_meta("fabric-loader-0.20.1-26.3");

        write_local_meta(dir.path(), &meta).expect("应能写入");

        let path = qcl_install::meta_path(dir.path(), "fabric-loader-0.20.1-26.3");
        assert!(path.is_file(), "应写到 versions/<id>/<id>.json");

        let read_back = read_local_meta(dir.path(), "fabric-loader-0.20.1-26.3").expect("应能读回");
        assert_eq!(read_back.id, meta.id);
        assert_eq!(read_back.main_class, meta.main_class);
    }

    #[test]
    fn corrupt_local_meta_is_ignored() {
        let dir = TempDir::new().expect("临时目录");
        let path = qcl_install::meta_path(dir.path(), "broken");
        std::fs::create_dir_all(path.parent().expect("应有父目录")).expect("应能建目录");
        std::fs::write(&path, b"{ not json").expect("应能写入");

        assert!(
            read_local_meta(dir.path(), "broken").is_none(),
            "损坏的文件应被忽略，让调用方回上游重新拉取"
        );
    }

    #[tokio::test]
    async fn load_meta_prefers_the_local_copy() {
        // 加载器版本不在官方清单里，只能从本地读。若这里改成先请求网络，
        // 装完 Fabric 之后启动就会因为「清单里找不到这个版本」而失败。
        let dir = TempDir::new().expect("临时目录");
        let meta = merged_meta("fabric-loader-0.20.1-26.3");
        write_local_meta(dir.path(), &meta).expect("应能写入");

        let downloader = HttpDownloader::new(dir.path()).expect("应能创建下载器");
        let loaded = load_meta(&downloader, "fabric-loader-0.20.1-26.3")
            .await
            .expect("应从本地读到");

        assert_eq!(loaded.id, "fabric-loader-0.20.1-26.3");
    }
}

#[cfg(test)]
mod live_tests {
    //! 对着真实上游跑一遍的测试。默认 `#[ignore]`：CI 不该依赖外部网络，
    //! 但排查「装了加载器却启动不了」这类问题时，先跑它们比猜快得多。
    //!
    //! ```bash
    //! cargo test -p qcl-desktop -- --ignored live_
    //! ```

    use super::{load_meta, load_meta_with_loader, read_local_meta};
    use qcl_net::HttpDownloader;
    use tempfile::TempDir;

    #[tokio::test]
    #[ignore = "需要访问 meta.fabricmc.net 与 Mojang 端点"]
    async fn live_fabric_merge_roundtrip() {
        let dir = TempDir::new().expect("临时目录");
        let downloader = HttpDownloader::new(dir.path()).expect("应能创建下载器");

        let merged = load_meta_with_loader(
            &downloader,
            "26.3",
            Some("0.20.1"),
            super::LoaderKind::Fabric,
            None,
            None,
            None,
        )
        .await
        .expect("应能合并出加载器版本");

        // 主类必须换成加载器入口，否则游戏起来还是原版。
        assert_eq!(
            merged.main_class,
            "net.fabricmc.loader.impl.launch.knot.KnotClient"
        );
        assert!(
            merged.id.starts_with("fabric-loader-0.20.1-"),
            "id 为 {}",
            merged.id
        );

        // 父版本的关键信息必须还在，否则装不上或起不来。
        assert!(merged.asset_index.is_some(), "资产索引应继承自原版");
        assert!(
            merged
                .downloads
                .as_ref()
                .and_then(|d| d.client.as_ref())
                .is_some()
        );
        assert!(merged.required_java_major().is_some());

        // 加载器的库要并进来，而且 fabric-loader 自身必须有摘要与大小——
        // 它在上游 profile 里只有坐标，是我们回 maven 补齐的。
        let loader_lib = merged
            .libraries
            .iter()
            .find(|library| library.name.starts_with("net.fabricmc:fabric-loader:"))
            .expect("应含 fabric-loader");
        let artifact = loader_lib
            .downloads
            .as_ref()
            .and_then(|downloads| downloads.artifact.as_ref())
            .expect("fabric-loader 应有主构件");
        assert_eq!(artifact.sha1.len(), 40, "摘要应是完整 SHA-1");
        assert!(artifact.size > 0, "大小应已探测");

        // 落盘后应能从本地读回——启动走的就是这条路径。
        let reloaded = load_meta(&downloader, &merged.id)
            .await
            .expect("应能从本地读回");
        assert_eq!(reloaded.id, merged.id);
        assert_eq!(reloaded.main_class, merged.main_class);
        assert_eq!(reloaded.libraries.len(), merged.libraries.len());
        assert!(
            read_local_meta(dir.path(), &merged.id).is_some(),
            "合并结果应已写入 versions/<id>/<id>.json"
        );
    }
}

#[cfg(test)]
mod offline_tests {
    use super::{load_meta_with_loader, resolve_installer_java, resolve_java, write_local_meta};
    use crate::settings::Settings;
    use qcl_core::version::{JavaVersion, VersionMeta};
    use qcl_install::{ForgeKind, forge_version_id};
    use qcl_java::JavaRequirement;
    use qcl_net::HttpDownloader;
    use tempfile::TempDir;

    fn meta(id: &str, main_class: &str) -> VersionMeta {
        let raw = r#"{
            "id": "__ID__",
            "type": "release",
            "mainClass": "__MAIN__",
            "releaseTime": "2026-09-15T11:23:02+00:00",
            "time": "2026-09-15T11:23:02+00:00",
            "libraries": [],
            "arguments": { "game": [], "jvm": [] }
        }"#
        .replace("__ID__", id)
        .replace("__MAIN__", main_class);

        serde_json::from_str(&raw).expect("夹具应可解析")
    }

    #[tokio::test]
    async fn installer_uses_manual_java_and_game_checks_its_own_minimum() {
        let dir = TempDir::new().expect("临时目录");
        let home = dir.path().join("custom-jdk");
        let java = qcl_java::java_executable(&home);
        std::fs::create_dir_all(home.join("bin")).expect("创建 bin");
        std::fs::write(&java, b"").expect("创建 java");
        std::fs::write(home.join("release"), "JAVA_VERSION=\"17.0.1\"").expect("写入版本号");
        let settings = Settings {
            java_path: Some(java.clone()),
            ..Settings::default()
        };
        let mut vanilla = meta("1.21.1", "test.Main");
        vanilla.java_version = Some(JavaVersion {
            component: None,
            major_version: 21,
        });
        for kind in [ForgeKind::Forge, ForgeKind::NeoForge] {
            let selected = resolve_installer_java(dir.path(), &settings, &vanilla, kind, "1.0")
                .await
                .expect("安装器可使用指定的 Java 17");
            assert_eq!(selected.as_ref(), Some(&java));
        }
        let error = resolve_java(dir.path(), &settings, JavaRequirement::Game(21))
            .await
            .expect_err("游戏不允许低版本 Java");
        assert!(error.contains("17.0.1") && error.contains("21"));
    }

    #[tokio::test]
    async fn missing_manual_java_blocks_new_installs_but_not_cached_loader_checks() {
        let dir = TempDir::new().expect("临时目录");
        let settings = Settings {
            java_path: Some(qcl_java::java_executable(&dir.path().join("missing"))),
            ..Settings::default()
        };
        let vanilla = meta("1.21.1", "test.Main");
        for kind in [ForgeKind::Forge, ForgeKind::NeoForge] {
            let error = resolve_installer_java(dir.path(), &settings, &vanilla, kind, "1.0")
                .await
                .expect_err("手动路径不可用时不能静默改用其他 Java");
            assert!(error.contains(kind.display()) && error.contains("missing"));
            let id = forge_version_id(kind, &vanilla.id, "1.0");
            write_local_meta(dir.path(), &meta(&id, "test.Loader")).expect("写入加载器元数据");
            assert_eq!(
                resolve_installer_java(dir.path(), &settings, &vanilla, kind, "1.0")
                    .await
                    .expect("检查已安装文件不需要 Java"),
                None
            );
        }
    }

    #[tokio::test]
    async fn merged_meta_comes_from_disk_when_present() {
        // 装过一次之后合并结果就在 `versions/<id>/<id>.json`。启动不该再去上游
        // 取 profile 与库摘要——断网就等于拒绝启动，而文件其实早就齐了。
        let dir = TempDir::new().expect("临时目录");
        // 模拟旧版安装，没有原版 JSON。若先查父版本，就会错误地要求联网。
        assert!(!qcl_install::meta_path(dir.path(), "26.3").exists());

        // 塞一个上游绝不可能产生的标记：返回它就证明走的是本地文件。
        write_local_meta(
            dir.path(),
            &meta("fabric-loader-0.20.1-26.3", "qcl.test.LocalMarker"),
        )
        .expect("写入合并结果");

        let downloader = HttpDownloader::new(dir.path()).expect("下载器");
        let loaded = load_meta_with_loader(
            &downloader,
            "26.3",
            Some("0.20.1"),
            super::LoaderKind::Fabric,
            None,
            None,
            None,
        )
        .await
        .expect("本地已有合并结果");

        assert_eq!(
            loaded.main_class, "qcl.test.LocalMarker",
            "不该用上游结果覆盖本地的合并结果"
        );
        assert_eq!(loaded.id, "fabric-loader-0.20.1-26.3");
    }
}
