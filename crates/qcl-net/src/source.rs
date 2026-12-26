// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 下载源。
//!
//! Mojang 的下载端点在部分网络下不可达，[BMCLAPI](https://bmclapidoc.bangbang93.com/)
//! 提供了同结构的镜像。这里负责地址匹配、策略选择和按资源分组的短期回退。
//!
//! 用地址改写而不是在每个调用点各写一套 URL，是因为 URL 的来源太分散——版本清单、
//! 版本 JSON 里的 client jar、libraries 的 artifact、资产对象、Fabric 元数据，
//! 任何一处漏改，用户看到的就是「其他都下好了，卡在某一个文件」。

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 官方前缀 → 镜像前缀。
///
/// 两处不是简单换主机：
///
/// - `libraries.minecraft.net/<path>` 在镜像上是 `/maven/<path>`
/// - `resources.download.minecraft.net/<xx>/<hash>` 在镜像上是 `/assets/<xx>/<hash>`
///
/// 其余（`piston-meta`、`piston-data`、`launchermeta`、`launcher`）保持路径不变。
/// `piston-data` 是 1.19 之后客户端 jar 所在的主机，文档没写，**实测可用**
/// （`/v1/objects/<sha>/client.jar` 返回 206）。
const RULES: [(&str, &str); 11] = [
    (
        "https://piston-meta.mojang.com/",
        "https://bmclapi2.bangbang93.com/",
    ),
    (
        "https://piston-data.mojang.com/",
        "https://bmclapi2.bangbang93.com/",
    ),
    (
        "https://launchermeta.mojang.com/",
        "https://bmclapi2.bangbang93.com/",
    ),
    (
        "https://launcher.mojang.com/",
        "https://bmclapi2.bangbang93.com/",
    ),
    (
        "https://libraries.minecraft.net/",
        "https://bmclapi2.bangbang93.com/maven/",
    ),
    (
        "https://resources.download.minecraft.net/",
        "https://bmclapi2.bangbang93.com/assets/",
    ),
    (
        "http://resources.download.minecraft.net/",
        "https://bmclapi2.bangbang93.com/assets/",
    ),
    (
        "https://meta.fabricmc.net/",
        "https://bmclapi2.bangbang93.com/fabric-meta/",
    ),
    (
        "https://maven.fabricmc.net/",
        "https://bmclapi2.bangbang93.com/maven/",
    ),
    // Forge 与 NeoForge 的 maven 是**真镜像**（实测：pom 内容与官方 SHA-1 一致，
    // installer jar 经镜像 2.4 MB/s，官方只有约 500 B/s）。
    // 注意 `maven.neoforged.net` 的仓库路径带 `/releases/`，镜像上统一落在 `/maven/`。
    (
        "https://maven.minecraftforge.net/",
        "https://bmclapi2.bangbang93.com/maven/",
    ),
    (
        "https://maven.neoforged.net/releases/",
        "https://bmclapi2.bangbang93.com/maven/",
    ),
];

/// 官方地址 → 镜像地址；不是已知官方主机、或镜像确实不提供的返回 `None`。
///
/// `.sha1` 单独排除：maven 的 `.sha1` 纯文本镜像不提供（实测 `maven.fabricmc.net`
/// 有、`/maven` 下 404），改写过去只会多一次必然失败的请求。影响面很小——
/// 只有 Fabric 的 `fabric-loader` 条目缺摘要时会取它，其余库条目自带摘要。
fn mirror_of(url: &str) -> Option<String> {
    if url.ends_with(".sha1") {
        return None;
    }
    for (official, mirror) in RULES {
        if let Some(rest) = url.strip_prefix(official) {
            return Some(format!("{mirror}{rest}"));
        }
    }
    None
}

/// 下载源。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum DownloadSource {
    /// 从原站开始，根据近期的可用性调整同类请求。
    #[default]
    Auto,
    /// 仅使用原站，不添加 BMCLAPI 候选。
    Official,
    /// BMCLAPI 镜像，国内可达性更好。
    Bmclapi,
}

impl DownloadSource {
    /// 把官方地址改写成该源的地址。
    ///
    /// 不认识的主机原样返回（认证、Modrinth 等都不该被改写）。官方源直接返回原值，
    /// 不产生任何分配。
    ///
    /// 前缀比对带上结尾的 `/`：`https://piston-meta.mojang.com.evil.com/` 这种
    /// 相似主机不会被误判成官方域名。
    pub fn rewrite<'a>(self, url: &'a str) -> Cow<'a, str> {
        if self != Self::Bmclapi {
            return Cow::Borrowed(url);
        }

        match mirror_of(url) {
            Some(mirror) => Cow::Owned(mirror),
            None => Cow::Borrowed(url),
        }
    }

    /// 静态尝试顺序。未知主机不改写，下载器还会按同类资源的近期可用性调序。
    #[must_use]
    pub fn candidates<'a>(self, url: &'a str) -> Vec<Cow<'a, str>> {
        if self == Self::Official {
            // 旧清单有可能已经写入镜像绝对地址。严格模式不再主动请求该入口。
            if is_bmclapi(url) {
                return Vec::new();
            }
            return vec![Cow::Borrowed(url)];
        }
        self.ordered(url, mirror_of(url).map(Cow::Owned))
    }

    pub(crate) fn ordered<'a>(
        self,
        url: &'a str,
        mirror: Option<Cow<'a, str>>,
    ) -> Vec<Cow<'a, str>> {
        let original = Cow::Borrowed(url);
        match (self, mirror) {
            (Self::Auto, Some(other)) => vec![original, other],
            (Self::Bmclapi, Some(other)) => vec![other, original],
            _ => vec![original],
        }
    }

    /// 配置里的字符串形式。
    #[must_use]
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Official => "official",
            Self::Bmclapi => "bmclapi",
        }
    }

    /// 从配置里的字符串解析，无法识别时回落到官方源。
    ///
    /// 回落而不是报错：配置文件是用户能改的，写错一个值不该让启动器起不来。
    #[must_use]
    pub fn parse(value: &str) -> Self {
        match value.trim() {
            "auto" => Self::Auto,
            "bmclapi" => Self::Bmclapi,
            _ => Self::Official,
        }
    }
}

pub(crate) fn is_bmclapi(url: &str) -> bool {
    reqwest::Url::parse(url)
        .is_ok_and(|parsed| parsed.host_str() == Some("bmclapi2.bangbang93.com"))
}

/// 不同上游的可达性互不影响。Forge 的构建列表使用专用接口，单独记录。
fn group(url: &str) -> Option<&'static str> {
    if url.ends_with("/maven-metadata.xml") {
        return Some(if url.contains("/net/neoforged/") {
            "neoforge-list"
        } else {
            "forge-list"
        });
    }
    RULES
        .iter()
        .find(|(prefix, _)| url.starts_with(prefix))
        .map(|(prefix, _)| *prefix)
}

/// 只有备选源真正成功后才调整后续顺序。过一分钟重新尝试首选源。
#[derive(Debug, Default)]
pub(crate) struct SourceHealth(Mutex<HashMap<&'static str, Instant>>);

impl SourceHealth {
    pub(crate) fn prefer_backup(&self, url: &str) -> bool {
        let Some(key) = group(url) else { return false };
        let cache = self.0.lock().unwrap_or_else(|err| err.into_inner());
        cache
            .get(key)
            .is_some_and(|at| at.elapsed() < Duration::from_secs(60))
    }

    pub(crate) fn record(&self, url: &str, backup: bool) {
        let Some(key) = group(url) else { return };
        let mut cache = self.0.lock().unwrap_or_else(|err| err.into_inner());
        if backup {
            // 仅本次实际换源时记时，命中历史顺序不会续期。
            cache.insert(key, Instant::now());
        } else {
            cache.remove(key);
        }
    }
}

/// 一次安装中已成功取回内容的来源。网络层不把 URL 或服务端错误正文交给进度界面。
#[derive(Debug, Default, Clone, Copy)]
pub struct SourceUsage {
    /// 至少一次直接从原地址取得内容。
    pub original: bool,
    /// 至少一次通过 BMCLAPI 取得内容。
    pub bmclapi: bool,
    /// 最近一次使用另一来源的原因。
    pub fallback: Option<&'static str>,
}

impl SourceUsage {
    /// 供界面展示的来源标识。尚无下载或全部命中本地缓存时为空。
    #[must_use]
    pub fn label(self) -> Option<&'static str> {
        match (self.original, self.bmclapi) {
            (true, true) => Some("mixed"),
            (true, false) => Some("official"),
            (false, true) => Some("bmclapi"),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cooldown_expires_and_does_not_affect_other_hosts() {
        let url = "https://resources.download.minecraft.net/ab/abc";
        let health = SourceHealth::default();
        health.record(url, true);
        assert!(health.prefer_backup("https://resources.download.minecraft.net/bc/bcd"));
        assert!(
            !health
                .prefer_backup("https://piston-meta.mojang.com/mc/game/version_manifest_v2.json")
        );
        health.0.lock().unwrap().insert(
            group(url).unwrap(),
            Instant::now() - Duration::from_secs(61),
        );
        assert!(!health.prefer_backup(url));
    }
}
