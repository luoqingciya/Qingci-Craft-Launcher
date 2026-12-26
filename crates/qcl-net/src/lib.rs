// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 下载层：下载计划、完整性校验与重试策略。
//!
//! 下载计划和重试策略独立于 HTTP 实现。缓存和配置使用同目录的临时文件替换。

use std::io::Write;
use std::path::Path;

pub mod executor;
pub mod http;
pub mod plan;
pub mod retry;
pub mod source;
pub mod verify;

pub use executor::{
    DownloadError, DownloadFailure, DownloadOps, DownloadOptions, DownloadReport, Progress,
    execute_plan,
};
pub use http::{HttpDownloader, HttpMethod, HttpResponse, RequestBody};
pub use plan::{
    DownloadPlan, DownloadTask, asset_index_task, plan_assets, plan_assets_with_base,
    plan_version_files,
};
pub use retry::{RetryPolicy, is_retryable_status};
pub use source::DownloadSource;
pub use verify::{Sha1Hasher, hex_sha1, hex_sha256, verify_sha1, verify_sha256};

/// 同目录临时文件写完才替换目标，避免中断时留下半份缓存。
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let parent = path.parent().ok_or_else(|| {
        std::io::Error::new(std::io::ErrorKind::InvalidInput, "目标文件缺少父目录")
    })?;
    std::fs::create_dir_all(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent)?;
    temp.write_all(bytes)?;
    temp.persist(path)?;
    Ok(())
}
