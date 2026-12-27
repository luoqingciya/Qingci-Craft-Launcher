// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 译名发布协议。清单只声明版本、长度和摘要，不能指定额外下载地址。

use std::collections::HashMap;

use qcl_net::verify_sha256;
use serde::Deserialize;

use crate::ModError;

pub(super) const MAX_SIZE: usize = 16 * 1024 * 1024;

#[derive(Debug, Default, Deserialize)]
pub(super) struct Tables {
    pub(super) names: HashMap<String, String>,
    pub(super) aliases: HashMap<String, String>,
    pub(super) categories: HashMap<String, String>,
}

impl Tables {
    pub(super) fn valid(&self) -> bool {
        [&self.names, &self.aliases, &self.categories]
            .into_iter()
            .all(|table| {
                !table.is_empty()
                    && table
                        .iter()
                        .all(|(k, v)| !k.trim().is_empty() && !v.trim().is_empty())
            })
    }
}

#[derive(Deserialize)]
pub(super) struct Bundle {
    schema: u32,
    version: String,
    #[serde(flatten)]
    pub(super) tables: Tables,
}

impl Bundle {
    pub(super) fn parse(raw: &[u8]) -> Result<Self, ModError> {
        let data: Self = serde_json::from_slice(raw)?;
        if data.schema != 1 || version_key(&data.version).is_none() {
            return Err(ModError::Download("无法识别译名库版本".into()));
        }
        if !data.tables.valid() {
            return Err(ModError::Download("译名库含空表或空白条目".into()));
        }
        Ok(data)
    }
}

#[derive(Deserialize)]
pub(super) struct Manifest {
    schema: u32,
    pub(super) version: String,
    sha256: String,
    pub(super) size: usize,
}

impl Manifest {
    pub(super) fn parse(raw: &[u8]) -> Result<Self, ModError> {
        let data: Self = serde_json::from_slice(raw)?;
        if data.schema != 1
            || version_key(&data.version).is_none()
            || !(1..=MAX_SIZE).contains(&data.size)
            || data.sha256.len() != 64
            || !data
                .sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(ModError::Download("译名库清单无效".into()));
        }
        Ok(data)
    }

    fn matches(&self, bytes: &[u8]) -> bool {
        bytes.len() == self.size && verify_sha256(&self.sha256, bytes)
    }

    pub(super) fn is_current(&self, local: &Bundle, raw: &[u8]) -> Result<bool, ModError> {
        if version_key(&local.version) > version_key(&self.version) {
            return Err(ModError::Download("拒绝回退译名库版本".into()));
        }
        Ok(local.version == self.version && self.matches(raw))
    }

    pub(super) fn verify(&self, bytes: &[u8]) -> Result<Tables, ModError> {
        if !self.matches(bytes) {
            return Err(ModError::Download(
                "译名库大小或 SHA-256 与清单不一致".into(),
            ));
        }
        let bundle = Bundle::parse(bytes)?;
        if bundle.version != self.version {
            return Err(ModError::Download("译名库版本与清单不一致".into()));
        }
        Ok(bundle.tables)
    }
}

/// 限定 URL 中的版本段，按数字比较同一天的第 2 和第 10 次发布。
fn version_key(version: &str) -> Option<[u64; 4]> {
    let mut parts = version.split('.');
    let mut part = || parts.next()?.parse::<u64>().ok();
    let [year, month, day, revision] = [part()?, part()?, part()?, part()?];
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    ((1..=9999).contains(&year)
        && (1..=12).contains(&month)
        && (1..=days).contains(&day)
        && revision > 0
        && format!("{year:04}.{month:02}.{day:02}.{revision}") == version)
        .then_some([year, month, day, revision])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const PACK: &[u8] = br#"{"schema":1,"version":"2026.12.27.2","names":{"a":"x"},"aliases":{"b":"y"},"categories":{"c":"z"}}"#;

    fn manifest(version: &str) -> Manifest {
        let raw = json!({
            "schema":1, "version":version, "size":PACK.len(), "sha256":qcl_net::hex_sha256(PACK),
        });
        Manifest::parse(raw.to_string().as_bytes()).unwrap()
    }

    #[test]
    fn versions_follow_release_order_and_cannot_redirect_requests() {
        assert!(version_key("2024.02.29.1").is_some());
        for invalid in [
            "2026.2.27.1",
            "2026.02.29.1",
            "2026.04.31.1",
            "2026.00.12.1",
            "2026.12.27.01",
            "2026.12.27.0",
            "2026.12.27.1/other",
            "10000.01.01.1",
            "../data",
        ] {
            assert!(version_key(invalid).is_none(), "{invalid}");
        }
        let cached = Bundle::parse(PACK).unwrap();
        assert!(manifest("2026.12.27.1").is_current(&cached, PACK).is_err());
        assert!(!manifest("2026.12.27.10").is_current(&cached, PACK).unwrap());
    }

    #[test]
    fn bundle_must_match_its_manifest() {
        let latest = manifest("2026.12.27.2");
        let cached = Bundle::parse(PACK).unwrap();
        assert!(latest.is_current(&cached, PACK).unwrap());
        assert!(!latest.is_current(&cached, b"oops").unwrap());
        assert_eq!(latest.verify(PACK).unwrap().names["a"], "x");
        assert!(latest.verify(b"oops").is_err());
        assert!(manifest("2026.12.27.3").verify(PACK).is_err());
    }

    #[test]
    fn all_tables_must_be_usable() {
        for key in ["names", "aliases", "categories"] {
            let mut payload: serde_json::Value = serde_json::from_slice(PACK).unwrap();
            for bad in [json!({}), json!({" ":"value"}), json!({"key":" "})] {
                payload[key] = bad;
                assert!(Bundle::parse(payload.to_string().as_bytes()).is_err());
            }
        }
    }
}
