// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 手动测速。仅测公开版本清单，绝不修改实际下载任务的选源和回退状态。

use std::time::{Duration, Instant};

use qcl_install::manifest::{VERSION_MANIFEST_URL, parse_manifest};
use qcl_net::{DownloadSource, HttpDownloader};
use serde::Serialize;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SourceTestResult {
    source: &'static str,
    elapsed_ms: u128,
    error: Option<String>,
}

async fn probe(downloader: &HttpDownloader, source: DownloadSource) -> SourceTestResult {
    let url = source.rewrite(VERSION_MANIFEST_URL);
    let started = Instant::now();
    let request = downloader.fetch_text_with_user_agent(
        &url,
        concat!("QingciCraftLauncher/", env!("CARGO_PKG_VERSION")),
    );
    let error = match tokio::time::timeout(Duration::from_secs(8), request).await {
        Err(_) => Some("连接超时".to_owned()),
        Ok(Err(_)) => Some("请求失败".to_owned()),
        Ok(Ok(raw)) => parse_manifest(&raw)
            .err()
            .map(|_| "版本清单无效".to_owned()),
    };
    SourceTestResult {
        source: source.as_str(),
        elapsed_ms: started.elapsed().as_millis(),
        error,
    }
}

/// 仅点击测速按钮时访问两站。每个地址只发一个请求，不经过自动调序和重试。
#[tauri::command]
pub(crate) async fn test_download_sources(
    state: tauri::State<'_, crate::AppState>,
) -> Result<Vec<SourceTestResult>, String> {
    let (client, _) = state.context()?;
    let (official, mirror) = tokio::join!(
        probe(&client, DownloadSource::Official),
        probe(&client, DownloadSource::Bmclapi),
    );
    Ok(vec![official, mirror])
}
