// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 进程共用一组译名。按真实启动顺序串行验证迁移、更新、恢复和错误处理。

use std::fs;
use std::time::{Duration, SystemTime};

use qcl_mods::zh_names;
use qcl_net::{HttpDownloader, hex_sha256};
use serde_json::{Value, json};
use tempfile::TempDir;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

const MANIFEST: &str = "/releases/latest/download/manifest.json";
const VERSION: &str = "2026.12.27.2";

fn package(version: &str) -> Vec<u8> {
    serde_json::to_vec(&json!({
        "schema": 1,
        "version": version,
        "names": {"example": "新译名"},
        "aliases": {"新搜索词": "example"},
        "categories": {"optimization": "新分类"},
    }))
    .unwrap()
}

fn manifest(version: &str, bytes: &[u8]) -> Value {
    json!({"schema": 1, "version": version, "size": bytes.len(), "sha256": hex_sha256(bytes)})
}

async fn release(server: &MockServer, meta: &Value, body: Option<Vec<u8>>) {
    server.reset().await;
    Mock::given(method("GET"))
        .and(path(MANIFEST))
        .respond_with(ResponseTemplate::new(200).set_body_json(meta))
        .mount(server)
        .await;
    if let Some(bytes) = body {
        let version = meta["version"].as_str().unwrap();
        Mock::given(method("GET"))
            .and(path(format!(
                "/releases/download/v{version}/translations.json"
            )))
            .respond_with(ResponseTemplate::new(200).set_body_bytes(bytes))
            .mount(server)
            .await;
    }
}

async fn assert_public_requests(server: &MockServer, count: usize) {
    let requests = server.received_requests().await.unwrap();
    assert_eq!(requests.len(), count);
    for request in requests {
        assert!(!request.headers.contains_key("authorization"));
        assert!(request.headers.contains_key("user-agent"));
    }
}

#[tokio::test]
async fn refresh_fetches_verifies_and_caches() {
    let dir = TempDir::new().unwrap();
    let root = dir.path();
    let downloader = HttpDownloader::new(root).unwrap();
    let server = MockServer::start().await;
    let base = format!("{}/releases/", server.uri());
    let refresh = || zh_names::refresh(&downloader, &base, root);
    let cache = zh_names::cache_dir(root);
    let target = cache.join("translations.json");
    let legacy = cache.join("mod-zh.json");
    let old = r#"{"old":"旧名"}"#;
    fs::create_dir_all(&cache).unwrap();
    fs::write(&legacy, old).unwrap();
    fs::write(cache.join("mod-search-aliases.json"), r#"{"旧名":"old"}"#).unwrap();
    fs::write(cache.join("mod-categories-zh.json"), r#"{"magic":"魔法"}"#).unwrap();

    // 旧版缓存可离线读取，但不应推迟首次新源检查。初次联网失败也不删旧文件。
    assert!(!zh_names::load_cache(root));
    assert!(!zh_names::cache_is_fresh(root));
    assert!(refresh().await.is_err());
    assert_eq!(zh_names::zh_name("old").as_deref(), Some("旧名"));
    assert!(!target.exists());

    let good = package(VERSION);
    let meta = manifest(VERSION, &good);
    release(&server, &meta, Some(good.clone())).await;
    let result = refresh().await.unwrap();
    assert_eq!((result.names, result.aliases, result.categories), (1, 1, 1));
    assert_public_requests(&server, 2).await;
    assert_eq!(fs::read(&target).unwrap(), good);
    assert_eq!(fs::read_to_string(&legacy).unwrap(), old);
    assert!(zh_names::cache_is_fresh(root));
    assert_eq!(zh_names::resolve_query("新搜索词"), "example");
    assert_eq!(
        zh_names::category_label("optimization").as_deref(),
        Some("新分类")
    );
    assert!(zh_names::load_cache(root));
    assert_eq!(zh_names::zh_name("example").as_deref(), Some("新译名"));

    // 过期只取清单，摘要命中时延长 24 小时，不重下数据。
    fs::File::options()
        .write(true)
        .open(&target)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(86401))
        .unwrap();
    assert!(!zh_names::cache_is_fresh(root));
    assert!(!zh_names::load_cache(root));
    assert_eq!(zh_names::zh_name("example").as_deref(), Some("新译名"));
    release(&server, &meta, None).await;
    assert_eq!(refresh().await.unwrap(), result);
    assert_public_requests(&server, 1).await;
    assert!(zh_names::cache_is_fresh(root));

    // 不可用的清单和回退版本都不能发起第二个请求。
    for (key, value) in [
        ("schema", json!(2)),
        ("size", json!(16 * 1024 * 1024 + 1)),
        ("size", json!(0)),
        ("version", json!("../latest")),
        ("version", json!("2026.12.27.1")),
        ("sha256", json!("x".repeat(64))),
    ] {
        let mut bad = meta.clone();
        bad[key] = value;
        release(&server, &bad, None).await;
        assert!(refresh().await.is_err());
        assert_public_requests(&server, 1).await;
        assert_eq!(fs::read(&target).unwrap(), good);
    }

    let next = "2026.12.27.10";
    let bytes = package(next);
    let mut empty: Value = serde_json::from_slice(&bytes).unwrap();
    empty["aliases"] = json!({});
    let empty = serde_json::to_vec(&empty).unwrap();
    let mut corrupt = bytes.clone();
    corrupt[0] ^= 1;
    for (info, body) in [
        (manifest(next, &bytes), None),
        (manifest(next, &bytes), Some(corrupt)),
        (manifest(next, &bytes), Some(bytes[1..].to_vec())),
        (manifest(next, &empty), Some(empty)),
        (manifest(next, &good), Some(good.clone())),
    ] {
        release(&server, &info, body).await;
        assert!(refresh().await.is_err());
        assert_eq!(fs::read(&target).unwrap(), good);
        assert_eq!(zh_names::resolve_query("新搜索词"), "example");
    }

    // 缓存损坏时同版本也要重新下载。随后可正常跨版本更新。
    fs::write(&target, b"{}").unwrap();
    assert!(!zh_names::load_cache(root));
    assert_eq!(zh_names::zh_name("old").as_deref(), Some("旧名"));
    release(&server, &meta, Some(good.clone())).await;
    refresh().await.unwrap();
    assert_public_requests(&server, 2).await;
    assert_eq!(fs::read(&target).unwrap(), good);
    release(&server, &manifest(next, &bytes), Some(bytes.clone())).await;
    refresh().await.unwrap();
    assert_eq!(fs::read(&target).unwrap(), bytes);
    assert_eq!(fs::read_to_string(legacy).unwrap(), old);
}
