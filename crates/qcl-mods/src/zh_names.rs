// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 模组中文译名库。
//!
//! 为什么需要它：Modrinth 的搜索索引只有英文（实测中文关键词 `total_hits = 0`），
//! 结果里的标题与描述也都是英文。译名库让「钠 / 锂 / 机械动力」这些中文习惯叫法
//! 至少在结果里能认出来。
//!
//! 启动时依次选择完整的新版缓存、旧版三份缓存、随包提供的基础译名。
//! 过期后在后台检查独立数据仓库的发布清单。按版本取完整数据包，
//! 校验通过才原子替换缓存和内存表。网络失败不影响已有译名。

mod bundle;

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{OnceLock, RwLock};
use std::time::{Duration, SystemTime};

use qcl_net::{HttpDownloader, write_atomic};

use crate::ModError;
use bundle::{Bundle, MAX_SIZE, Manifest, Tables};

/// 独立译名库的 GitHub Releases，清单和数据包均可匿名下载。
pub const DEFAULT_BASE: &str = "https://github.com/luoqingciya/Qingci-Mod-Translations/releases";

/// 缓存目录名，位于应用数据目录下。
const CACHE_DIR: &str = "mod-data";
const BUNDLE: &str = "translations.json";

/// 缓存多久算过期。到期前不再打扰仓库。
const CACHE_TTL: Duration = Duration::from_secs(24 * 60 * 60);

fn tables() -> &'static RwLock<Tables> {
    static TABLES: OnceLock<RwLock<Tables>> = OnceLock::new();
    TABLES.get_or_init(|| RwLock::new(Tables::default()))
}

/// 一次刷新的结果，用于日志与界面提示。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RefreshOutcome {
    /// 译名条目数。
    pub names: usize,
    /// 搜索别名条目数。
    pub aliases: usize,
    /// 分类标签数。
    pub categories: usize,
}

/// 缓存目录的完整路径。
#[must_use]
pub fn cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(CACHE_DIR)
}

fn cached(path: &Path) -> Option<(Vec<u8>, Bundle)> {
    if fs::metadata(path).ok()?.len() > MAX_SIZE as u64 {
        return None;
    }
    let raw = fs::read(path).ok()?;
    let data = Bundle::parse(&raw).ok()?;
    Some((raw, data))
}

// 旧版缓存和内置数据均按完整的三张表加载，避免混用不同来源的译名与别名。
fn fallback(dir: &Path) -> Tables {
    read_tables(Some(dir))
        .or_else(|| read_tables(None))
        .unwrap_or_default()
}

fn read_tables(dir: Option<&Path>) -> Option<Tables> {
    let read = |name: &str, embedded: &str| match dir {
        Some(path) => serde_json::from_slice(&fs::read(path.join(name)).ok()?).ok(),
        None => serde_json::from_str(embedded).ok(),
    };
    let next = Tables {
        names: read("mod-zh.json", include_str!("embedded/mod-zh.json"))?,
        aliases: read(
            "mod-search-aliases.json",
            include_str!("embedded/mod-search-aliases.json"),
        )?,
        categories: read(
            "mod-categories-zh.json",
            include_str!("embedded/mod-categories-zh.json"),
        )?,
    };
    next.valid().then_some(next)
}

/// 从本地加载三张表，返回是否命中有效期内的新版缓存。保留旧文件。
pub fn load_cache(data_dir: &Path) -> bool {
    let dir = cache_dir(data_dir);
    let path = dir.join(BUNDLE);
    if let Some((_, data)) = cached(&path) {
        install(data.tables);
        return recent(&path);
    }
    install(fallback(&dir));
    false
}

/// 缓存是否还在有效期内。旧版、损坏或时间异常的缓存应重新检查。
#[must_use]
pub fn cache_is_fresh(data_dir: &Path) -> bool {
    let path = cache_dir(data_dir).join(BUNDLE);
    recent(&path) && cached(&path).is_some()
}

fn recent(path: &Path) -> bool {
    fs::metadata(path)
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|modified| SystemTime::now().duration_since(modified).ok())
        .is_some_and(|age| age < CACHE_TTL)
}

/// 拉取最新数据，校验后写入缓存并替换内存表。
///
/// `base` 是仓库根地址，测试里可以指向 mock server。
pub async fn refresh(
    downloader: &HttpDownloader,
    base: &str,
    data_dir: &Path,
) -> Result<RefreshOutcome, ModError> {
    let base = base.trim_end_matches('/');
    let raw = downloader
        .fetch_bytes_limited(
            &format!("{base}/latest/download/manifest.json"),
            crate::USER_AGENT,
            16 * 1024,
        )
        .await
        .map_err(|error| ModError::Network(error.to_string()))?;
    let manifest = Manifest::parse(&raw)?;

    let path = cache_dir(data_dir).join(BUNDLE);
    if let Some((bytes, data)) = cached(&path)
        && manifest.is_current(&data, &bytes)?
    {
        fs::File::options()
            .write(true)
            .open(&path)
            .and_then(|file| file.set_modified(SystemTime::now()))
            .map_err(|error| ModError::Download(format!("更新缓存时间失败：{error}")))?;
        return Ok(install(data.tables));
    }

    let url = format!("{base}/download/v{}/{BUNDLE}", manifest.version);
    let bytes = downloader
        .fetch_bytes_limited(&url, crate::USER_AGENT, manifest.size)
        .await
        .map_err(|error| ModError::Network(error.to_string()))?;
    let next = manifest.verify(&bytes)?;
    write_atomic(&path, &bytes)
        .map_err(|error| ModError::Download(format!("替换缓存失败：{error}")))?;
    Ok(install(next))
}

fn install(next: Tables) -> RefreshOutcome {
    let outcome = RefreshOutcome {
        names: next.names.len(),
        aliases: next.aliases.len(),
        categories: next.categories.len(),
    };

    if let Ok(mut guard) = tables().write() {
        *guard = next;
    }

    outcome
}

/// 查一个项目的 slug 对应的中文名。
#[must_use]
pub fn zh_name(slug: &str) -> Option<String> {
    tables()
        .read()
        .ok()
        .and_then(|guard| guard.names.get(slug).cloned())
}

/// 把中文搜索词换成英文关键词。
///
/// Modrinth 的索引只有英文（「钠」返回 0 条），所以输入中文时先查这张表。
/// 查不到就原样返回——用户可能本来就在搜英文。
#[must_use]
pub fn resolve_query(input: &str) -> String {
    let trimmed = input.trim();
    tables()
        .read()
        .ok()
        .and_then(|guard| guard.aliases.get(trimmed).cloned())
        .unwrap_or_else(|| trimmed.to_owned())
}

/// 取分类的中文标签。没有译名时返回 `None`，界面退回原始 id。
#[must_use]
pub fn category_label(id: &str) -> Option<String> {
    tables()
        .read()
        .ok()
        .and_then(|guard| guard.categories.get(id).cloned())
}

/// 译名库的条目数，用于自检与日志。
#[must_use]
pub fn entry_count() -> usize {
    tables().read().map(|guard| guard.names.len()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use tempfile::TempDir;

    /// 三张表是进程级全局状态，而测试默认并行跑——不加锁会互相覆盖。
    static TABLE_LOCK: Mutex<()> = Mutex::new(());

    fn lock() -> std::sync::MutexGuard<'static, ()> {
        TABLE_LOCK.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn set_tables(names: &str, aliases: &str, categories: &str) {
        let next = Tables {
            names: serde_json::from_str(names).unwrap(),
            aliases: serde_json::from_str(aliases).unwrap(),
            categories: serde_json::from_str(categories).unwrap(),
        };
        *tables().write().expect("锁可用") = next;
    }

    #[test]
    fn lookups_read_from_the_current_tables() {
        let _guard = lock();
        set_tables(
            r#"{"sodium":"钠"}"#,
            r#"{"钠":"sodium"}"#,
            r#"{"optimization":"优化"}"#,
        );

        assert_eq!(zh_name("sodium").as_deref(), Some("钠"));
        assert_eq!(resolve_query(" 钠 "), "sodium");
        assert_eq!(category_label("optimization").as_deref(), Some("优化"));
        assert_eq!(entry_count(), 1);
    }

    #[test]
    fn unknown_keys_fall_back_gracefully() {
        let _guard = lock();
        set_tables(r#"{"sodium":"钠"}"#, "{}", "{}");

        // 查不到就退回英文，不该 panic 也不该返回空串。
        assert_eq!(zh_name("some-unknown-mod"), None);
        assert_eq!(zh_name(""), None);
        assert_eq!(resolve_query("unknown"), "unknown");
        assert_eq!(category_label("nope"), None);
    }

    #[test]
    fn offline_first_start_has_names_aliases_and_categories() {
        let _guard = lock();
        let dir = TempDir::new().unwrap();
        load_cache(dir.path());
        assert_eq!(zh_name("iris").as_deref(), Some("铱 · 光影加载器"));
        assert_eq!(resolve_query("小地图"), "minimap");
        assert_eq!(category_label("optimization").as_deref(), Some("优化"));
        assert!(!cache_dir(dir.path()).exists());
    }

    #[test]
    fn load_cache_reads_what_was_written() {
        let _guard = lock();
        let dir = TempDir::new().expect("临时目录");
        let cache = cache_dir(dir.path());
        std::fs::create_dir_all(&cache).expect("建目录");
        std::fs::write(cache.join("mod-zh.json"), r#"{"create":"机械动力"}"#).expect("写文件");
        std::fs::write(
            cache.join("mod-search-aliases.json"),
            r#"{"机械动力":"create"}"#,
        )
        .expect("写文件");
        std::fs::write(cache.join("mod-categories-zh.json"), r#"{"magic":"魔法"}"#)
            .expect("写文件");

        load_cache(dir.path());

        assert_eq!(zh_name("create").as_deref(), Some("机械动力"));
        assert_eq!(resolve_query("机械动力"), "create");
        assert_eq!(category_label("magic").as_deref(), Some("魔法"));
    }

    #[test]
    fn load_cache_tolerates_missing_and_broken_files() {
        let _guard = lock();
        let dir = TempDir::new().expect("临时目录");
        let cache = cache_dir(dir.path());
        std::fs::create_dir_all(&cache).expect("建目录");
        std::fs::write(
            cache.join("mod-zh.json"),
            r#"{"private-entry":"旧版自定义"}"#,
        )
        .unwrap();
        std::fs::write(cache.join("mod-search-aliases.json"), "{坏掉的").unwrap();
        std::fs::write(cache.join(BUNDLE), b"{}").unwrap();
        load_cache(dir.path());

        assert_eq!(zh_name("private-entry"), None);
        assert_eq!(zh_name("sodium").as_deref(), Some("钠"));
        assert_eq!(resolve_query("钠"), "sodium");
        assert!(category_label("optimization").is_some());
        assert!(!cache_is_fresh(dir.path()));
    }

    #[test]
    fn cache_is_fresh_only_for_valid_recent_bundles() {
        let dir = TempDir::new().expect("临时目录");
        let cache = cache_dir(dir.path());
        assert!(!cache_is_fresh(dir.path()));
        let path = cache.join(BUNDLE);
        let contents = br#"{"schema":1,"version":"2026.12.27.1","names":{"a":"x"},"aliases":{"b":"y"},"categories":{"c":"z"}}"#;
        write_atomic(&path, contents).unwrap();
        assert!(cache_is_fresh(dir.path()));
        let file = fs::File::options().write(true).open(&path).unwrap();
        file.set_modified(SystemTime::now() - CACHE_TTL).unwrap();
        assert!(!cache_is_fresh(dir.path()));
        file.set_modified(SystemTime::now() + CACHE_TTL).unwrap();
        assert!(!cache_is_fresh(dir.path()));
    }
}
