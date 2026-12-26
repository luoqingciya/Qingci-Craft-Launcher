// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 版本清单与版本元数据的获取。
//!
//! 这是所有安装流程的第一步，CLI 与桌面端都需要，因此放在编排层而不是各自的
//! 入口里——否则两处会各写一份「拉清单、找版本、校验 SHA-1」，而其中任何一处
//! 漏掉校验都不会被立刻发现。

use std::path::{Path, PathBuf};

use qcl_core::version::{VersionEntry, VersionManifest, VersionMeta};
use qcl_net::{DownloadError, HttpDownloader, verify_sha1};

/// 官方版本清单地址。
pub const VERSION_MANIFEST_URL: &str =
    "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";

/// 获取过程中的错误。
#[derive(Debug, thiserror::Error)]
pub enum ManifestError {
    /// 网络失败。
    #[error("获取失败：{0}")]
    Download(#[from] DownloadError),

    /// JSON 解析失败。
    #[error("解析失败：{0}")]
    Parse(#[from] serde_json::Error),

    /// 返回了可解析但不可用的空版本清单。
    #[error("版本清单为空")]
    Empty,

    /// 版本元数据的 SHA-1 与清单声明不符。
    ///
    /// 元数据决定了要下载哪些文件、用什么参数启动，被篡改的后果比单个文件
    /// 损坏严重得多，因此宁可在这里失败。
    #[error("版本元数据校验失败（可能被截断或篡改）：{0}")]
    Checksum(String),

    /// 元数据与清单中的版本不一致。
    #[error("版本元数据与清单不符，期望 {expected}，实际 {actual}")]
    VersionMismatch {
        /// 清单指定的版本。
        expected: String,
        /// 下载到的版本。
        actual: String,
    },

    /// 无法持久化版本元数据。
    #[error("缓存版本元数据失败：{0}")]
    Cache(#[from] std::io::Error),

    /// 清单里没有这个版本。
    #[error("版本清单中不存在 `{0}`")]
    NotFound(String),
}

/// 拉取官方版本清单。
pub async fn fetch_manifest(downloader: &HttpDownloader) -> Result<VersionManifest, ManifestError> {
    fetch_manifest_from(downloader, VERSION_MANIFEST_URL).await
}

/// 同 [`fetch_manifest`]，但可指定地址。
///
/// 地址若是常量，测试就只能去访问公网——那种「测试」要么不稳定，要么根本没在跑。
pub async fn fetch_manifest_from(
    downloader: &HttpDownloader,
    url: &str,
) -> Result<VersionManifest, ManifestError> {
    downloader.fetch_text_checked(url, parse_manifest).await
}

/// 手动测速和正式下载采用同一套清单校验，避免把空结果当作可用的来源。
pub fn parse_manifest(raw: &str) -> Result<VersionManifest, ManifestError> {
    let manifest: VersionManifest = serde_json::from_str(raw)?;
    if manifest.versions.is_empty() {
        return Err(ManifestError::Empty);
    }
    Ok(manifest)
}

/// 在清单里定位版本。
///
/// `requested` 为 `latest` 时取 `latest.release` 指针指向的版本，而不是列表第一项——
/// 清单顺序是 Mojang 的更新时间顺序，不保证等价于版本新旧。
pub fn resolve_version<'a>(
    manifest: &'a VersionManifest,
    requested: &str,
) -> Result<&'a VersionEntry, ManifestError> {
    let id = if requested == "latest" {
        manifest.latest.release.as_str()
    } else {
        requested
    };

    manifest
        .find(id)
        .ok_or_else(|| ManifestError::NotFound(id.to_owned()))
}

/// 拉取某个原版版本的元数据。通过清单摘要校验后，原样缓存 JSON。
///
/// Forge 的 DOWNLOAD_MOJMAPS 要读 `downloads.client_mappings` 等字段，
/// 将 `VersionMeta` 重新序列化会丢弃这些不参与启动的字段。
pub async fn fetch_meta(
    downloader: &HttpDownloader,
    entry: &VersionEntry,
) -> Result<VersionMeta, ManifestError> {
    fetch_meta_raw(downloader, entry)
        .await
        .map(|(meta, _)| meta)
}

/// 同时返回原始 JSON，供需要读取扩展字段的安装步骤使用。
pub(crate) async fn fetch_meta_raw(
    downloader: &HttpDownloader,
    entry: &VersionEntry,
) -> Result<(VersionMeta, String), ManifestError> {
    let (meta, raw) = downloader
        .fetch_text_checked(&entry.url, |raw| {
            if let Some(expected) = entry.sha1.as_deref()
                && !verify_sha1(expected, raw.as_bytes())
            {
                return Err(ManifestError::Checksum(entry.url.clone()));
            }
            let meta: VersionMeta = serde_json::from_str(raw)?;
            if meta.id != entry.id {
                return Err(ManifestError::VersionMismatch {
                    expected: entry.id.clone(),
                    actual: meta.id,
                });
            }
            Ok((meta, raw.to_owned()))
        })
        .await?;
    if entry.sha1.is_some() {
        write_raw_meta(downloader.game_dir(), &meta.id, raw.as_bytes())?;
    }
    Ok((meta, raw))
}

// 版本号同时是目录名和文件名的一部分。来自上游的值不能带路径分隔符或盘符。
fn valid_id(id: &str) -> bool {
    !matches!(id, "" | "." | "..") && !id.contains(['/', '\\', ':'])
}

/// 版本元数据的落盘路径：`<game>/versions/<id>/<id>.json`。
///
/// 与官方启动器的布局一致。合并后的加载器版本也写在这里，所以启动前能直接读，
/// 不必每次去上游取 profile。
#[must_use]
pub fn meta_path(game_dir: &Path, version: &str) -> PathBuf {
    game_dir
        .join("versions")
        .join(version)
        .join(format!("{version}.json"))
}

/// 读本地版本元数据；文件不存在或内容损坏时返回 `None`。
///
/// 损坏不报错是刻意的：这份文件可以由上游重新生成，读不出来就当作「没装过」，
/// 让调用方走一遍安装流程。
#[must_use]
pub fn read_meta(game_dir: &Path, version: &str) -> Option<VersionMeta> {
    if !valid_id(version) {
        return None;
    }
    let raw = std::fs::read_to_string(meta_path(game_dir, version)).ok()?;
    let meta: VersionMeta = serde_json::from_str(&raw).ok()?;
    (meta.id == version).then_some(meta)
}

/// 把版本元数据写到标准位置。
pub fn write_meta(game_dir: &Path, meta: &VersionMeta) -> std::io::Result<()> {
    let raw = serde_json::to_vec_pretty(meta).map_err(std::io::Error::other)?;
    write_raw_meta(game_dir, &meta.id, &raw)
}

pub(crate) fn write_raw_meta(game_dir: &Path, id: &str, raw: &[u8]) -> std::io::Result<()> {
    if !valid_id(id) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "非法版本号",
        ));
    }
    qcl_net::write_atomic(&meta_path(game_dir, id), raw)
}
