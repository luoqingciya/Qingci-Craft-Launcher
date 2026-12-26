// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 下载源改写。
//!
//! 每一条映射都对应一个真实 URL——写错一个，用户看到的是「其他都下好了，
//! 卡在某一个文件」，而这类问题在日志里只表现为一次 404。

use qcl_net::DownloadSource;

#[test]
fn 官方源不改写也不分配() {
    let url = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
    assert_eq!(DownloadSource::Official.rewrite(url), url);
    // 官方源必须是零成本路径，否则每次请求都多一次分配。
    assert!(matches!(
        DownloadSource::Official.rewrite(url),
        std::borrow::Cow::Borrowed(_)
    ));
}

#[test]
fn 元数据与客户端_jar_保持路径只换主机() {
    let cases = [
        (
            "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json",
            "https://bmclapi2.bangbang93.com/mc/game/version_manifest_v2.json",
        ),
        (
            "https://piston-data.mojang.com/v1/objects/e877b6a07acd633fb3bb475002175cec036e7b87/client.jar",
            "https://bmclapi2.bangbang93.com/v1/objects/e877b6a07acd633fb3bb475002175cec036e7b87/client.jar",
        ),
        (
            "https://launchermeta.mojang.com/mc/game/version_manifest.json",
            "https://bmclapi2.bangbang93.com/mc/game/version_manifest.json",
        ),
        (
            "https://launcher.mojang.com/v1/objects/abc/client.jar",
            "https://bmclapi2.bangbang93.com/v1/objects/abc/client.jar",
        ),
    ];
    for (official, mirror) in cases {
        assert_eq!(DownloadSource::Bmclapi.rewrite(official), mirror);
    }
}

#[test]
fn 库与资源要加路径前缀() {
    // 这两条不是简单换主机：libraries 走 /maven，assets 走 /assets。
    assert_eq!(
        DownloadSource::Bmclapi.rewrite(
            "https://libraries.minecraft.net/at/yawk/lz4/lz4-java/1.10.1/lz4-java-1.10.1.jar"
        ),
        "https://bmclapi2.bangbang93.com/maven/at/yawk/lz4/lz4-java/1.10.1/lz4-java-1.10.1.jar"
    );
    assert_eq!(
        DownloadSource::Bmclapi.rewrite("https://resources.download.minecraft.net/ab/abcdef"),
        "https://bmclapi2.bangbang93.com/assets/ab/abcdef"
    );
    // 1.7.10 的资源地址是 http，也要认。
    assert_eq!(
        DownloadSource::Bmclapi.rewrite("http://resources.download.minecraft.net/ab/abcdef"),
        "https://bmclapi2.bangbang93.com/assets/ab/abcdef"
    );
}

#[test]
fn fabric_的元数据与_maven() {
    assert_eq!(
        DownloadSource::Bmclapi.rewrite("https://meta.fabricmc.net/v2/versions/loader/26.3"),
        "https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader/26.3"
    );
    assert_eq!(
        DownloadSource::Bmclapi.rewrite("https://maven.fabricmc.net/net/fabricmc/x/y.jar"),
        "https://bmclapi2.bangbang93.com/maven/net/fabricmc/x/y.jar"
    );
}

#[test]
fn 其他主机原样返回() {
    // 认证、Modrinth 都不该被改写。
    for url in [
        "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
        "https://api.modrinth.com/v2/search",
        "https://qcl.luoqingciya.cn/releases/latest.json",
    ] {
        assert_eq!(DownloadSource::Bmclapi.rewrite(url), url);
    }
}

#[test]
fn 相似主机不会被误判() {
    // 前缀比对带上结尾的 `/`，所以这些都不算官方域名。
    for url in [
        "https://piston-meta.mojang.com.evil.com/x",
        "https://evil.com/https://piston-meta.mojang.com/x",
        "https://notlibraries.minecraft.net/x",
    ] {
        assert_eq!(DownloadSource::Bmclapi.rewrite(url), url, "{url}");
    }
}

#[test]
fn 配置值可往返且无法识别时回落官方() {
    assert_eq!(DownloadSource::default(), DownloadSource::Auto);
    assert_eq!(DownloadSource::parse("auto").as_str(), "auto");
    assert_eq!(DownloadSource::parse("bmclapi"), DownloadSource::Bmclapi);
    assert_eq!(
        DownloadSource::parse(" official "),
        DownloadSource::Official
    );
    // 配置文件是用户能改的，写错一个值不该让启动器起不来。
    assert_eq!(
        DownloadSource::parse("mirror-please"),
        DownloadSource::Official
    );
    assert_eq!(DownloadSource::parse(""), DownloadSource::Official);

    assert_eq!(DownloadSource::Bmclapi.as_str(), "bmclapi");
    assert_eq!(DownloadSource::Official.as_str(), "official");
}

#[test]
fn 镜像启用时官方地址作为兜底排在后面() {
    // 实测 BMCLAPI 的元数据端点会 302 到 CDN，那些节点在某些网络下直接 reset。
    // 只给一个地址的话，用户切到镜像反而连版本列表都拿不到。
    let url = "https://piston-meta.mojang.com/v1/packages/abc/34.json";
    let candidates = DownloadSource::Bmclapi.candidates(url);

    assert_eq!(candidates.len(), 2, "镜像 + 官方兜底");
    assert_eq!(
        candidates[0],
        "https://bmclapi2.bangbang93.com/v1/packages/abc/34.json"
    );
    assert_eq!(candidates[1], url, "兜底必须是原始官方地址");
}

#[test]
fn 自动模式官方优先且仅官方模式不访问镜像() {
    // 自动模式要回落：`meta.fabricmc.net` 在部分网络下根本连不通，
    // 只给官方地址等于把加载器安装卡死（用户实际遇到过）。
    let url = "https://meta.fabricmc.net/v2/versions/loader/26.2/0.20.1/profile/json";
    assert_eq!(DownloadSource::Official.candidates(url), [url]);
    let candidates = DownloadSource::Auto.candidates(url);

    assert_eq!(candidates.len(), 2, "官方优先 + 镜像兜底");
    assert_eq!(candidates[0], url, "首选必须是官方");
    assert_eq!(
        candidates[1],
        "https://bmclapi2.bangbang93.com/fabric-meta/v2/versions/loader/26.2/0.20.1/profile/json"
    );
}

#[test]
fn 非官方主机只有一个候选不会重试() {
    // 认证与 Modrinth 不该因为下载源是镜像就多试一次。
    for url in [
        "https://login.microsoftonline.com/consumers/oauth2/v2.0/token",
        "https://api.modrinth.com/v2/search",
    ] {
        let candidates = DownloadSource::Bmclapi.candidates(url);
        assert_eq!(candidates.len(), 1, "{url}");
        assert_eq!(candidates[0], url);
    }
}

#[test]
fn sha1_文本始终走官方() {
    // 镜像的 maven 下没有 `.sha1`（实测 404），改写过去只会多一次必然失败的请求。
    // 只有 fabric-loader 缺 sha1 时会取它，所以省下的是每次装 Fabric 的一个往返。
    let url = "https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar.sha1";

    assert_eq!(DownloadSource::Bmclapi.rewrite(url), url);
    // 只有一个候选，意味着不会先打镜像再回落。
    assert_eq!(DownloadSource::Bmclapi.candidates(url).len(), 1);
}

#[test]
fn sha1_旁边的_jar_仍然走镜像() {
    // 排除的是 `.sha1` 这一种后缀，不是整个 maven 路径。
    let jar =
        "https://maven.fabricmc.net/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar";
    assert_eq!(
        DownloadSource::Bmclapi.rewrite(jar),
        "https://bmclapi2.bangbang93.com/maven/net/fabricmc/fabric-loader/0.20.1/fabric-loader-0.20.1.jar"
    );
    assert_eq!(DownloadSource::Bmclapi.candidates(jar).len(), 2);
}

#[test]
fn 严格模式不再请求缓存中写死的镜像入口() {
    let url = "https://bmclapi2.bangbang93.com/assets/ab/abc";
    assert!(DownloadSource::Official.candidates(url).is_empty());
    assert_eq!(DownloadSource::Auto.candidates(url), [url]);
}

#[tokio::test]
async fn 仅官方在失败时也不向镜像发送请求() {
    use qcl_net::{DownloadError, HttpDownloader};
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::method};
    let original = MockServer::start().await;
    let mirror = MockServer::start().await;
    Mock::given(method("GET"))
        .respond_with(ResponseTemplate::new(404))
        .expect(1)
        .mount(&original)
        .await;
    let dir = tempfile::tempdir().unwrap();
    let client = HttpDownloader::with_source(dir.path(), DownloadSource::Official).unwrap();
    let result: Result<(), DownloadError> = client
        .fetch_text_pair_checked(&original.uri(), &mirror.uri(), |_, _| Ok(()))
        .await;
    assert!(result.is_err());
    assert!(mirror.received_requests().await.unwrap().is_empty());
    assert_eq!(client.source_usage().label(), None);
}

#[tokio::test]
async fn 校验失败切换并短期记住同类资源的可用来源() {
    use qcl_net::{DownloadError, HttpDownloader};
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};
    let server = MockServer::start().await;
    let original = format!("{}/maven-metadata.xml", server.uri());
    let mirror = format!("{}/mirror", server.uri());
    Mock::given(path("/maven-metadata.xml"))
        .respond_with(ResponseTemplate::new(200).set_body_string("bad data"))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/mirror"))
        .respond_with(ResponseTemplate::new(200).set_body_string("valid"))
        .expect(2)
        .mount(&server)
        .await;

    let dir = tempfile::tempdir().unwrap();
    let client = HttpDownloader::new(dir.path()).unwrap();
    for expected in ["内容校验失败", "首选源近期不可用"] {
        let task = client.for_install();
        task.fetch_text_pair_checked(&original, &mirror, |is_mirror, body| {
            if body == "valid" && is_mirror {
                Ok(())
            } else {
                Err(DownloadError::Checksum("bad data".to_owned()))
            }
        })
        .await
        .unwrap();
        assert_eq!(task.source_usage().label(), Some("bmclapi"));
        assert_eq!(task.source_usage().fallback, Some(expected));
    }
    // 任务共享调序信息，但后台刷新和两个任务的下载来源独立。
    assert_eq!(client.source_usage().label(), None);
}

#[tokio::test]
async fn 镜像请求失败先切官方再考虑重试() {
    use qcl_net::{DownloadError, HttpDownloader};
    use wiremock::{Mock, MockServer, ResponseTemplate, matchers::path};
    let server = MockServer::start().await;
    let original = format!("{}/original", server.uri());
    let mirror = format!("{}/mirror", server.uri());
    Mock::given(path("/mirror"))
        .respond_with(ResponseTemplate::new(503))
        .expect(1)
        .mount(&server)
        .await;
    Mock::given(path("/original"))
        .respond_with(ResponseTemplate::new(200))
        .expect(1)
        .mount(&server)
        .await;
    let dir = tempfile::tempdir().unwrap();
    let client = HttpDownloader::with_source(dir.path(), DownloadSource::Bmclapi).unwrap();
    client
        .fetch_text_pair_checked(&original, &mirror, |is_mirror, _| {
            assert!(!is_mirror);
            Ok::<_, DownloadError>(())
        })
        .await
        .unwrap();
    assert_eq!(client.source_usage().label(), Some("official"));
    assert_eq!(client.source_usage().fallback, Some("请求失败"));
}
