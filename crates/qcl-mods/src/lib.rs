// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 模组管理：从 Modrinth 搜索并安装到 `mods/`。
//!
//! 只做三件事，每件都可以单独测：
//!
//! 1. [`search`]：按游戏版本与加载器筛选项目
//! 2. [`resolve_file`]：把项目解析成「一个具体要下载的文件」
//! 3. [`install`]：下载并校验到 `mods/`
//!
//! 批量安装只处理标记为必需的依赖，先完成依赖再替换主文件。

pub mod manifest;
pub mod zh_names;

use futures_util::{StreamExt, stream};
use qcl_net::{DownloadOps, DownloadOptions, DownloadPlan, DownloadTask, HttpDownloader};
use serde::Deserialize;
use std::sync::Arc;

/// Modrinth API 根地址。
pub const MODRINTH_API: &str = "https://api.modrinth.com/v2";

/// 请求时带的 User-Agent。
///
/// Modrinth 要求标明客户端身份，否则可能被限流；带上仓库地址也方便他们联系。
pub const USER_AGENT: &str =
    "luoqingci/QingciCraftLauncher/0.1.0 (github.com/luoqingciya/Qingci-Craft-Launcher)";

/// 一次搜索返回的项目。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModSummary {
    /// 项目 id（安装时用它）。
    pub project_id: String,
    /// 人类可读的短名，如 `sodium`。
    pub slug: String,
    /// 标题。
    pub title: String,
    /// 一句话描述。
    pub description: String,
    /// 下载量。
    pub downloads: u64,
    /// 作者。
    pub author: String,
    /// 图标地址。项目没上传图标时为 `None`。
    pub icon_url: Option<String>,
}

/// 一个具体可下载的模组文件。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModFile {
    /// 所属项目 id。
    pub project_id: String,
    /// 版本号，如 `mc26.3-0.9.3-beta.1-fabric`。
    pub version_number: String,
    /// 文件名，如 `sodium-fabric-0.9.3-beta.1+mc26.3.jar`。
    pub filename: String,
    /// 下载地址。
    pub url: String,
    /// 官方给出的 SHA-1。
    pub sha1: String,
    /// 文件大小。
    pub size: u64,
    /// 必需的依赖（Modrinth 项目 id）。
    ///
    /// 大多数 Fabric 模组依赖 Fabric API（项目 id `P7dR8mSH`），
    /// 只装模组本体、不装依赖，游戏会在加载阶段报「requires fabric-api」。
    pub dependencies: Vec<String>,
}

/// 模组操作中的错误。
#[derive(Debug, thiserror::Error)]
pub enum ModError {
    /// 网络失败。
    #[error("网络错误：{0}")]
    Network(String),

    /// 清单写入前读取原有数据失败。
    #[error("读取模组来源清单失败，已保留原清单：{0}")]
    Manifest(String),

    /// 响应无法解析。
    #[error("响应解析失败：{0}")]
    Parse(#[from] serde_json::Error),

    /// 该游戏版本 + 加载器下没有可用文件。
    #[error("{0} 没有适配该游戏版本与加载器的文件")]
    NoCompatibleFile(String),

    /// 文件名不安全（含路径分隔符或 `..`）。
    #[error("文件名不安全：{0}")]
    UnsafeFilename(String),

    /// 文件名已被手动安装的文件或另一个项目占用。
    #[error("模组文件冲突，已保留原文件：{0}")]
    Conflict(String),

    /// 已有依赖没有出现在当前版本的兼容构建中，不能盲目并排安装两份。
    #[error("已有依赖 {0} 不在兼容列表中，请先在「已安装」中检查更新")]
    DependencyMismatch(String),

    /// 下载或校验失败。
    #[error("下载失败：{0}")]
    Download(String),
}

#[derive(Debug, Deserialize)]
struct SearchResponse {
    #[serde(default)]
    hits: Vec<SearchHit>,
}

#[derive(Debug, Deserialize)]
struct SearchHit {
    project_id: String,
    slug: String,
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    downloads: u64,
    #[serde(default)]
    author: String,
    #[serde(default)]
    icon_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct VersionEntry {
    version_number: String,
    #[serde(default)]
    files: Vec<VersionFile>,
    #[serde(default)]
    dependencies: Vec<DependencyEntry>,
}

#[derive(Debug, Deserialize)]
struct VersionFile {
    url: String,
    filename: String,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    hashes: Hashes,
}

#[derive(Debug, Deserialize)]
struct DependencyEntry {
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    dependency_type: String,
}

#[derive(Debug, Default, Deserialize)]
struct Hashes {
    #[serde(default)]
    sha1: String,
}

/// 搜索模组。
///
/// `loader` 传 `fabric` / `quilt` / `forge` 等；传空串表示不按加载器筛选。
pub async fn search(
    downloader: &HttpDownloader,
    query: &str,
    game_version: &str,
    loader: &str,
    limit: usize,
) -> Result<Vec<ModSummary>, ModError> {
    search_with_filters(downloader, query, game_version, loader, &[], limit).await
}

/// 带内容分类筛选的搜索。
///
/// `categories` 是 Modrinth 的分类 id（如 `optimization`、`technology`）；
/// 多个之间是「或」——用户同时点「优化」和「科技」时想看的是两类都算。
pub async fn search_with_filters(
    downloader: &HttpDownloader,
    query: &str,
    game_version: &str,
    loader: &str,
    categories: &[String],
    limit: usize,
) -> Result<Vec<ModSummary>, ModError> {
    search_with_filters_from(
        downloader,
        MODRINTH_API,
        query,
        game_version,
        loader,
        categories,
        limit,
    )
    .await
}

/// 同 [`search_with_filters`]，但可指定 API 根地址。
pub async fn search_with_filters_from(
    downloader: &HttpDownloader,
    api: &str,
    query: &str,
    game_version: &str,
    loader: &str,
    categories: &[String],
    limit: usize,
) -> Result<Vec<ModSummary>, ModError> {
    let url = format!(
        "{}/search?query={}&limit={}&facets={}",
        api.trim_end_matches('/'),
        encode_query_value(query),
        limit.clamp(1, 50),
        encode_query_value(&facets(game_version, loader, categories))
    );

    let raw = downloader
        .fetch_text_with_user_agent(&url, USER_AGENT)
        .await
        .map_err(|error| ModError::Network(error.to_string()))?;

    let parsed: SearchResponse = serde_json::from_str(&raw)?;

    Ok(parsed
        .hits
        .into_iter()
        .map(|hit| ModSummary {
            project_id: hit.project_id,
            slug: hit.slug,
            title: hit.title,
            description: hit.description,
            downloads: hit.downloads,
            author: hit.author,
            icon_url: hit.icon_url,
        })
        .collect())
}

/// 同 [`search`]，但可指定 API 根地址。
pub async fn search_from(
    downloader: &HttpDownloader,
    api: &str,
    query: &str,
    game_version: &str,
    loader: &str,
    limit: usize,
) -> Result<Vec<ModSummary>, ModError> {
    search_with_filters_from(downloader, api, query, game_version, loader, &[], limit).await
}

/// 把项目解析成适配该游戏版本与加载器的文件。
pub async fn resolve_file(
    downloader: &HttpDownloader,
    project_id: &str,
    game_version: &str,
    loader: &str,
) -> Result<ModFile, ModError> {
    resolve_file_from(downloader, MODRINTH_API, project_id, game_version, loader).await
}

/// 同 [`resolve_file`]，但可指定 API 根地址。
pub async fn resolve_file_from(
    downloader: &HttpDownloader,
    api: &str,
    project_id: &str,
    game_version: &str,
    loader: &str,
) -> Result<ModFile, ModError> {
    resolve_build(downloader, api, project_id, game_version, loader, None).await
}

async fn resolve_build(
    downloader: &HttpDownloader,
    api: &str,
    project_id: &str,
    game_version: &str,
    loader: &str,
    installed_dependency: Option<&str>,
) -> Result<ModFile, ModError> {
    let url = format!(
        "{}/project/{}/version?game_versions={}&loaders={}",
        api.trim_end_matches('/'),
        encode_query_value(project_id),
        encode_query_value(&format!("[\"{game_version}\"]")),
        encode_query_value(&format!("[\"{loader}\"]"))
    );

    let raw = downloader
        .fetch_text_with_user_agent(&url, USER_AGENT)
        .await
        .map_err(|error| ModError::Network(error.to_string()))?;

    let versions: Vec<VersionEntry> = serde_json::from_str(&raw)?;

    // 主模组按发布时间取最新构建。依赖已有兼容构建时复用它，
    // 避免给同一实例装上两个不同版本的 Fabric API 等公共依赖。
    for version in versions {
        let Some(file) = pick_primary(&version.files) else {
            continue;
        };
        if installed_dependency.is_some_and(|name| name != file.filename) {
            continue;
        }

        if file.hashes.sha1.len() != 40
            || !file
                .hashes
                .sha1
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err(ModError::Download(format!(
                "{} 缺少有效的 SHA-1，无法校验",
                file.filename
            )));
        }

        // 只取「必需」的依赖：可选依赖（如联动模组）装上去反而可能冲突。
        let dependencies = version
            .dependencies
            .iter()
            .filter(|dep| dep.dependency_type == "required")
            .filter_map(|dep| dep.project_id.clone())
            .collect();

        return Ok(ModFile {
            project_id: project_id.to_owned(),
            version_number: version.version_number,
            filename: sanitize_filename(&file.filename)?,
            url: file.url.clone(),
            sha1: file.hashes.sha1.clone(),
            size: file.size,
            dependencies,
        });
    }

    match installed_dependency {
        Some(name) => Err(ModError::DependencyMismatch(name.to_owned())),
        None => Err(ModError::NoCompatibleFile(project_id.to_owned())),
    }
}

/// 把文件下载到 `<游戏目录>/mods/`，并校验 SHA-1。
pub async fn install(downloader: Arc<HttpDownloader>, file: &ModFile) -> Result<String, ModError> {
    install_checked(downloader, file)
        .await
        .map(|(path, _)| path)
}

// 同名不保证内容一致。已有的手动文件只能在校验一致时复用，不能直接覆盖。
async fn install_checked(
    downloader: Arc<HttpDownloader>,
    file: &ModFile,
) -> Result<(String, bool), ModError> {
    let safe = sanitize_filename(&file.filename)?;
    let path = format!("mods/{safe}");

    let task = DownloadTask {
        url: file.url.clone(),
        path: path.clone(),
        sha1: file.sha1.clone(),
        size: file.size,
    };

    let mods_dir = downloader.game_dir().join("mods");
    let known = manifest::read_manifest(&mods_dir)?;
    match std::fs::symlink_metadata(mods_dir.join(&safe)) {
        Ok(meta) => {
            if !meta.is_file() {
                return Err(ModError::Conflict(safe));
            }
            match known.get(&safe) {
                Some(entry) if entry.project_id == file.project_id => {}
                None if downloader.is_present(&task).await => {}
                _ => return Err(ModError::Conflict(safe)),
            }
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(ModError::Download(error.to_string())),
    }
    let ops: Arc<dyn DownloadOps> = downloader;
    let report = qcl_net::execute_plan(
        &DownloadPlan { tasks: vec![task] },
        &DownloadOptions::default(),
        ops,
        |_| {},
    )
    .await;

    if let Some(failure) = report.failures.into_iter().next() {
        return Err(ModError::Download(failure.error.to_string()));
    }

    // 记录失败时保留旧版，让更新流程可以重试。
    manifest::remember(&mods_dir, &safe, &file.project_id, &file.version_number)?;
    Ok((path, report.downloaded > 0))
}

/// 只保留文件名部分，并拒绝任何可能导致越界的写法。
///
/// 文件名来自远端，不能假设它规矩：`../../evil.jar` 这种一旦被接受就会写到游戏目录之外。
fn sanitize_filename(filename: &str) -> Result<String, ModError> {
    let trimmed = filename.trim();
    let unsafe_name = !trimmed.ends_with(".jar")
        || trimmed != filename
        || trimmed.contains(':')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.starts_with('.');

    if unsafe_name {
        return Err(ModError::UnsafeFilename(filename.to_owned()));
    }

    Ok(trimmed.to_owned())
}

/// 从 mods/ 里删除一个模组文件。
///
/// 只允许删 mods/ 下的 .jar：文件名来自界面，而界面上的文件名又来自远端，
/// 两道都当作不可信处理。删除前会把路径规范化，确保它确实落在 mods 目录内
/// （防止通过符号链接跳到别处）。
pub fn remove(game_dir: &std::path::Path, filename: &str) -> Result<(), ModError> {
    let safe = sanitize_filename(filename)?;
    let mods_dir = game_dir.join("mods");
    let target = mods_dir.join(&safe);

    // 用规范化路径比较，符号链接指向目录外时会被拦下。
    let Ok(root) = std::fs::canonicalize(&mods_dir) else {
        return Err(ModError::Download("mods 目录不存在".to_owned()));
    };
    let Ok(real) = std::fs::canonicalize(&target) else {
        return Err(ModError::Download(format!("{safe} 不存在")));
    };

    if real.parent() != Some(root.as_path())
        || !std::fs::symlink_metadata(&target).is_ok_and(|m| m.is_file())
    {
        return Err(ModError::UnsafeFilename(filename.to_owned()));
    }

    manifest::read_manifest(&mods_dir)?;
    std::fs::remove_file(&target).map_err(|error| ModError::Download(error.to_string()))?;

    // 清单里的条目一起清掉，否则更新检查会对一个不存在的文件反复报「有新版本」。
    manifest::forget(&mods_dir, &safe)?;

    Ok(())
}

/// 优先取 primary 文件，没有就取第一个。
fn pick_primary(files: &[VersionFile]) -> Option<&VersionFile> {
    files
        .iter()
        .find(|file| file.primary)
        .or_else(|| files.first())
}

/// 构造 Modrinth 的 facets 参数：项目类型 + 游戏版本 + 加载器。
fn facets(game_version: &str, loader: &str, categories: &[String]) -> String {
    let mut groups = vec![
        "[\"project_type:mod\"]".to_owned(),
        format!("[\"versions:{game_version}\"]"),
    ];
    if !loader.is_empty() {
        groups.push(format!("[\"categories:{loader}\"]"));
    }
    if !categories.is_empty() {
        // 同一组内是「或」：选「优化 + 科技」应该两类都出，而不是取交集。
        let items: Vec<String> = categories
            .iter()
            .map(|category| format!("\"categories:{category}\""))
            .collect();
        groups.push(format!("[{}]", items.join(",")));
    }
    format!("[{}]", groups.join(","))
}

/// 查询参数转义。
///
/// 只保留 RFC 3986 的 unreserved 字符与查询里合法的 `:`、`,`——
/// `[`、`]`、`"` 必须转义，否则 facets 里的 JSON 会破坏 URL。
fn encode_query_value(value: &str) -> String {
    let mut out = String::with_capacity(value.len() * 3);
    for byte in value.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b':' | b',' => {
                out.push(byte as char);
            }
            _ => out.push_str(&format!("%{byte:02X}")),
        }
    }
    out
}

/// 递归安装一个模组及其必需依赖。
///
/// 为什么必须做：大多数 Fabric 模组依赖 **Fabric API**，只装模组本体的话
/// 游戏会在加载阶段直接报 `requires fabric-api`。依赖关系由 Modrinth 的
/// `dependencies` 字段给出（`dependency_type == "required"`），比自己猜可靠。
///
/// 边界：
/// - 深度上限 [`MAX_DEPENDENCY_DEPTH`]，防止上游数据出问题时无限递归
/// - 同一个项目只装一次（用访问集合去重，也顺带处理循环依赖）
/// - 校验通过的文件直接复用，重复点「安装」不会重复下载
pub async fn install_with_dependencies(
    downloader: Arc<HttpDownloader>,
    project_id: &str,
    game_version: &str,
    loader: &str,
) -> Result<Vec<String>, ModError> {
    install_with_dependencies_from(downloader, MODRINTH_API, project_id, game_version, loader).await
}

/// 一个必需依赖的展示信息。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DependencyInfo {
    /// Modrinth 项目 id。
    pub project_id: String,
    /// 项目标题；查不到时为 `None`——依赖本身仍然有效，只是没有名字可显示。
    pub title: Option<String>,
}

/// 解析一个模组的必需依赖，并尽量补上项目标题。
///
/// 只取 `dependency_type == "required"`：可选依赖（联动模组）装上去反而可能冲突，
/// 安装流程也是这么筛的，两边必须一致，否则界面说的和实际装的会对不上。
pub async fn dependencies(
    downloader: &HttpDownloader,
    project_id: &str,
    game_version: &str,
    loader: &str,
) -> Result<Vec<DependencyInfo>, ModError> {
    dependencies_from(downloader, MODRINTH_API, project_id, game_version, loader).await
}

/// 同 [`dependencies`]，但可指定 API 根地址。
pub async fn dependencies_from(
    downloader: &HttpDownloader,
    api: &str,
    project_id: &str,
    game_version: &str,
    loader: &str,
) -> Result<Vec<DependencyInfo>, ModError> {
    let file = resolve_file_from(downloader, api, project_id, game_version, loader).await?;
    if file.dependencies.is_empty() {
        return Ok(Vec::new());
    }

    // 标题查不到不该让整件事失败：用户至少要知道「有依赖、会被装」。
    let titles = project_titles_from(downloader, api, &file.dependencies)
        .await
        .unwrap_or_default();

    Ok(file
        .dependencies
        .into_iter()
        .map(|id| DependencyInfo {
            title: titles.get(&id).cloned(),
            project_id: id,
        })
        .collect())
}

/// 批量取项目标题。
///
/// 用 `/projects?ids=[...]` 一次拿完：逐个请求会让「看依赖」这种随手一点的操作
/// 变成好几次往返。
async fn project_titles_from(
    downloader: &HttpDownloader,
    api: &str,
    ids: &[String],
) -> Result<std::collections::HashMap<String, String>, ModError> {
    let list = serde_json::to_string(ids)?;
    let url = format!(
        "{}/projects?ids={}",
        api.trim_end_matches('/'),
        encode_query_value(&list)
    );

    let raw = downloader
        .fetch_text_with_user_agent(&url, USER_AGENT)
        .await
        .map_err(|error| ModError::Network(error.to_string()))?;

    #[derive(Deserialize)]
    struct Project {
        id: String,
        title: String,
    }

    let projects: Vec<Project> = serde_json::from_str(&raw)?;
    Ok(projects
        .into_iter()
        .map(|project| (project.id, project.title))
        .collect())
}

/// 依赖递归的最大深度。
///
/// 实测 Fabric 生态的依赖链通常只有 1 层（模组 → Fabric API），
/// 取 4 是留出余量同时兜住上游数据异常。
pub const MAX_DEPENDENCY_DEPTH: usize = 4;

/// 同 [`install_with_dependencies`]，但可指定 API 根地址。
pub async fn install_with_dependencies_from(
    downloader: Arc<HttpDownloader>,
    api: &str,
    project_id: &str,
    game_version: &str,
    loader: &str,
) -> Result<Vec<String>, ModError> {
    let main = resolve_file_from(&downloader, api, project_id, game_version, loader).await?;
    install_resolved(downloader, api, &main, game_version, loader).await
}

/// 更新前重新确认来源。新旧文件是否同名由主文件决定，不能从本次下载列表推断，
/// 因为已经校验通过的文件会被跳过。
pub async fn update_from(
    downloader: Arc<HttpDownloader>,
    api: &str,
    project_id: &str,
    old_file: &str,
    game_version: &str,
    loader: &str,
) -> Result<Vec<String>, ModError> {
    let old_file = sanitize_filename(old_file)?;
    let mods = downloader.game_dir().join("mods");
    let original = manifest::read_manifest(&mods)?
        .remove(&old_file)
        .filter(|item| item.project_id == project_id)
        .ok_or_else(|| ModError::Conflict(old_file.clone()))?;
    let main = resolve_file_from(&downloader, api, project_id, game_version, loader).await?;
    let installed =
        install_resolved(Arc::clone(&downloader), api, &main, game_version, loader).await?;
    if main.filename != old_file {
        if manifest::read_manifest(&mods)?.get(&old_file) != Some(&original) {
            return Err(ModError::Conflict(old_file));
        }
        remove(downloader.game_dir(), &old_file)?;
    }
    Ok(installed)
}

async fn install_resolved(
    downloader: Arc<HttpDownloader>,
    api: &str,
    main: &ModFile,
    game_version: &str,
    loader: &str,
) -> Result<Vec<String>, ModError> {
    use std::collections::{HashSet, VecDeque};

    let mut visited = HashSet::from([main.project_id.clone()]);
    let mut filenames = HashSet::from([main.filename.clone()]);
    let mut queue: VecDeque<_> = main.dependencies.iter().map(|id| (id.clone(), 1)).collect();
    let mut dependencies = Vec::new();
    let mods = downloader.game_dir().join("mods");
    let known = manifest::read_manifest(&mods)?;
    while let Some((id, depth)) = queue.pop_front() {
        if !visited.insert(id.clone()) {
            continue;
        }
        let existing = known
            .iter()
            .find(|(name, entry)| {
                entry.project_id == id
                    && sanitize_filename(name).is_ok()
                    && mods.join(name).is_file()
            })
            .map(|(name, _)| name.as_str());
        let file = resolve_build(&downloader, api, &id, game_version, loader, existing).await?;
        if !filenames.insert(file.filename.clone()) {
            return Err(ModError::Conflict(file.filename));
        }
        if depth + 1 < MAX_DEPENDENCY_DEPTH {
            queue.extend(file.dependencies.iter().map(|id| (id.clone(), depth + 1)));
        }
        dependencies.push(file);
    }

    // 先解析完整依赖树。任一依赖找不到或下载失败，都不替换当前主模组。
    let mut installed = Vec::new();
    for file in dependencies.iter().rev().chain(std::iter::once(main)) {
        let (path, downloaded) = install_checked(Arc::clone(&downloader), file).await?;
        if downloaded {
            installed.push(path);
        }
    }
    Ok(installed)
}

/// 一个可更新的模组。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModUpdate {
    /// 已安装的文件名。
    pub file_name: String,
    /// Modrinth 项目 id。
    pub project_id: String,
    /// 当前版本号。
    pub current_version: String,
    /// 最新版本号。
    pub latest_version: String,
    /// 最新版本的文件名。
    pub latest_file_name: String,
}

/// 检查已安装模组的更新与兼容性。
///
/// 文件名变化或同名文件的内容与最新构建不同都需要更新。
///
/// 清单里没有的（用户手动丢进 `mods/` 的 jar）不参与检查：无法可靠地反推项目 id。
pub async fn check_updates(
    downloader: &HttpDownloader,
    game_version: &str,
    loader: &str,
) -> Result<UpdateReport, ModError> {
    check_updates_from(downloader, MODRINTH_API, game_version, loader).await
}

/// 同 [`check_updates`]，但可指定 API 根地址。
/// 一个与当前游戏版本/加载器不兼容的已装模组。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IncompatibleMod {
    /// 已安装的文件名。
    pub file_name: String,
    /// Modrinth 项目 id。
    pub project_id: String,
}

/// 一次更新检查的结果。
///
/// 分成两半是因为它们对用户的意义完全不同：`updates` 是「有新版本，点一下就好」，
/// `incompatible` 是「这个模组在当前版本下根本跑不起来，得自己想办法」。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct UpdateReport {
    /// 查询或解析失败的文件名单。不能把未完成的查询算作最新或不兼容。
    pub failed: Vec<String>,
    /// 有新版本的模组。
    pub updates: Vec<ModUpdate>,
    /// 当前版本/加载器下没有可用文件的模组。
    pub incompatible: Vec<IncompatibleMod>,
}

/// 同 [`check_updates`]，但可指定 API 根地址。
pub async fn check_updates_from(
    downloader: &HttpDownloader,
    api: &str,
    game_version: &str,
    loader: &str,
) -> Result<UpdateReport, ModError> {
    let mods_dir = downloader.game_dir().join("mods");
    let manifest = manifest::prune(&mods_dir, manifest::read_manifest(&mods_dir)?);

    let mut report = UpdateReport::default();

    // 有界并发，避免逐个等待网络响应。按清单顺序消费结果，界面顺序稳定。
    let mut checks = stream::iter(manifest)
        .map(|(file_name, installed)| async move {
            let result =
                resolve_file_from(downloader, api, &installed.project_id, game_version, loader)
                    .await;
            (file_name, installed, result)
        })
        .buffered(4);
    while let Some((file_name, installed, result)) = checks.next().await {
        match result {
            Ok(latest) => {
                if latest.filename != file_name
                    || !downloader
                        .verify_file(&format!("mods/{file_name}"), &latest.sha1)
                        .await
                {
                    report.updates.push(ModUpdate {
                        file_name,
                        project_id: installed.project_id,
                        current_version: installed.version_number,
                        latest_version: latest.version_number,
                        latest_file_name: latest.filename,
                    });
                }
            }
            // 只有「明确没有适配文件」才算不兼容。网络或解析错误不能算——
            // 一次断网就说「你的模组全废了」，比不报更糟。
            Err(ModError::NoCompatibleFile(_)) => report.incompatible.push(IncompatibleMod {
                file_name,
                project_id: installed.project_id,
            }),
            Err(_) => report.failed.push(file_name),
        }
    }

    Ok(report)
}
