// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 在临时目录实测正式数据源。普通 CI 使用本地模拟服务。

use qcl_mods::zh_names;
use qcl_net::HttpDownloader;

#[tokio::test]
#[ignore = "手动联网核验 GitHub Releases"]
async fn load_published_release_and_reopen_offline() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path();
    let downloader = HttpDownloader::new(dir).unwrap();
    let result = zh_names::refresh(&downloader, zh_names::DEFAULT_BASE, dir)
        .await
        .unwrap();
    assert!(result.names > 0 && result.aliases > 0);
    assert_eq!(result.categories, 19);
    assert!(zh_names::cache_is_fresh(dir));
    assert_eq!(zh_names::resolve_query("钠"), "sodium");
    let cached = zh_names::cache_dir(dir).join("translations.json");
    let data = std::fs::read(&cached).unwrap();
    zh_names::load_cache(dir);
    assert_eq!(zh_names::entry_count(), result.names);
    assert_eq!(zh_names::zh_name("sodium").as_deref(), Some("钠"));
    let checked = zh_names::refresh(&downloader, zh_names::DEFAULT_BASE, dir)
        .await
        .unwrap();
    assert_eq!(result, checked);
    assert_eq!(std::fs::read(cached).unwrap(), data);
}
