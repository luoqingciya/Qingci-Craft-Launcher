// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 实例目录的分配与删除。只有由启动器新建的独立目录允许整目录删除。

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use crate::settings::{self, Instance, Settings};

const MARKER: &str = ".qcl-instance";

// 先排除启动准备阶段，再查运行槽位。启动任务写入槽位后才会放开目录锁。
pub(crate) fn lock_change<'a, T>(
    usage: &'a tokio::sync::RwLock<()>,
    game: &std::sync::Mutex<Option<T>>,
) -> Result<tokio::sync::RwLockWriteGuard<'a, ()>, String> {
    let guard = usage
        .try_write()
        .map_err(|_| "正在处理实例文件，请稍后再操作实例目录".to_owned())?;
    if game.lock().map_err(|_| "状态锁已中毒")?.is_some() {
        return Err("请先停止游戏再操作实例目录".to_owned());
    }
    Ok(guard)
}

pub(crate) struct InstanceDirs<'a> {
    pub install: &'a Path,
    pub fallback: &'a Path,
}

fn overlaps(a: &Path, b: &Path) -> bool {
    a.starts_with(b) || b.starts_with(a)
}

// 其他实例的目录有可能还不存在。先解析已存在的祖先，避免链接别名绕开重叠检查。
fn resolved(path: &Path) -> Result<PathBuf, String> {
    match dunce::canonicalize(path) {
        Ok(path) => Ok(path),
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
                return Ok(resolved(parent)?.join(name));
            }
            Err(format!("无法确认目录位置：{}", path.display()))
        }
        Err(error) => Err(format!("无法确认目录位置 {}：{error}", path.display())),
    }
}

impl InstanceDirs<'_> {
    fn roots(&self) -> [PathBuf; 2] {
        [
            self.install.join("instances"),
            self.fallback.with_file_name("instances"),
        ]
    }

    /// 设置或删除目录前，连同其他实例的父、子目录一并保护。
    fn check(&self, settings: &Settings, name: &str, dir: &Path) -> Result<(), String> {
        let dir = resolved(dir)?;
        let default = resolved(&settings::default_game_dir(self.install))?;
        if overlaps(&dir, &default) || overlaps(&dir, &resolved(self.fallback)?) {
            return Err(
                "游戏目录不能与默认或回退目录重叠；要使用默认目录请点「恢复默认」".to_owned(),
            );
        }
        self.check_others(settings, name, &dir)
    }

    pub fn custom(&self, settings: &Settings, name: &str, dir: &Path) -> Result<PathBuf, String> {
        let path = std::path::absolute(dir).map_err(|error| format!("无效目录：{error}"))?;
        self.check(settings, name, &path)?;
        let path = settings::ensure_writable(&path)
            .map_err(|error| format!("{} 不可写：{error}", dir.display()))?;
        self.check(settings, name, &path)?;
        Ok(path)
    }

    pub fn check_default(&self, settings: &Settings, name: &str) -> Result<(), String> {
        self.check_others(
            settings,
            name,
            &resolved(&settings::default_game_dir(self.install))?,
        )?;
        self.check_others(settings, name, &resolved(self.fallback)?)
    }

    fn check_others(&self, settings: &Settings, name: &str, dir: &Path) -> Result<(), String> {
        for other in &settings.instances {
            if other.name != name
                && overlaps(
                    dir,
                    &resolved(&Settings::instance_dir(self.install, other))?,
                )
            {
                return Err(format!("游戏目录与实例「{}」重叠，请另选目录", other.name));
            }
        }
        Ok(())
    }

    /// 仅独占创建成功后才写归属标记，保留改名或「仅移除」后留下的原始目录。
    pub fn allocate(&self, settings: &Settings, name: &str) -> Result<PathBuf, String> {
        let [primary, fallback] = self.roots();
        let root = settings::ensure_writable(&primary)
            .or_else(|_| settings::ensure_writable(&fallback))
            .map_err(|error| format!("无法创建实例目录：{error}"))?;
        let base = crate::safe_dir_name(name);
        let mut dir = root.join(&base);
        let mut index = 1;
        loop {
            match fs::create_dir(&dir) {
                Ok(()) => {}
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    index += 1;
                    dir = root.join(format!("{base}-{index}"));
                    continue;
                }
                Err(error) => return Err(format!("无法创建 {}：{error}", dir.display())),
            }
            if let Err(error) = self.check(settings, name, &dir).and_then(|()| {
                fs::File::create_new(dir.join(MARKER))
                    .map(|_| ())
                    .map_err(|error| format!("写入实例标记失败：{error}"))
            }) {
                // 只清理刚创建的空目录，绝不递归处理其中出现的文件。
                let _ = fs::remove_dir(&dir);
                return Err(error);
            }
            return Ok(dir);
        }
    }

    /// 设置页只展示资格，实际删除时必须再检查一次。
    pub fn deletable(&self, settings: &Settings, instance: &Instance) -> Result<PathBuf, String> {
        let refused = || "仅能删除启动器创建的独立实例目录，请选择「仅移除」".to_owned();
        let dir = instance.dir.as_ref().ok_or_else(refused)?;
        let canonical = dunce::canonicalize(dir).map_err(|_| refused())?;
        if canonical != *dir
            || !self.roots().iter().any(|root| {
                resolved(root).is_ok_and(|path| canonical.parent() == Some(path.as_path()))
            })
            || !fs::symlink_metadata(dir.join(MARKER)).is_ok_and(|meta| meta.is_file())
        {
            return Err(refused());
        }
        self.check(settings, &instance.name, dir)?;
        Ok(canonical)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn with_dirs(test: impl FnOnce(&InstanceDirs<'_>, Settings)) {
        let temp = TempDir::new().unwrap();
        let dirs = InstanceDirs {
            install: &temp.path().join("app"),
            fallback: &temp.path().join("user/game"),
        };
        test(&dirs, Settings::default().normalize());
    }

    fn instance(name: &str, path: &Path) -> Instance {
        Instance {
            name: name.into(),
            dir: Some(path.to_owned()),
            ..Instance::default()
        }
    }

    #[test]
    fn directory_change_is_blocked_from_install_through_game_exit() {
        let usage = tokio::sync::RwLock::new(());
        let game = std::sync::Mutex::new(None);
        let preparing = usage.try_write().unwrap();
        assert!(usage.try_write().is_err());
        assert!(lock_change(&usage, &game).is_err());
        *game.lock().unwrap() = Some("running");
        drop(preparing);
        assert!(lock_change(&usage, &game).is_err());
        *game.lock().unwrap() = None;
        let changing = lock_change(&usage, &game).unwrap();
        assert!(usage.try_read().is_err());
        drop(changing);
        assert!(usage.try_read().is_ok());
    }

    #[test]
    fn renamed_removed_and_colliding_names_keep_distinct_files() {
        with_dirs(|dirs, mut saved| {
            let first = dirs.allocate(&saved, "A B").unwrap();
            fs::write(first.join("save"), "original").unwrap();
            saved.instances.push(instance("renamed", &first));
            let second = dirs.allocate(&saved, "A B").unwrap();
            let third = dirs.allocate(&saved, "A_B").unwrap();
            assert_ne!(first, second);
            assert_ne!(second, third);
            assert_ne!(first, third);
            assert_eq!(fs::read_to_string(first.join("save")).unwrap(), "original");
            assert_eq!(dirs.deletable(&saved, &saved.instances[1]).unwrap(), first);
        });
    }

    #[test]
    fn existing_custom_and_unmarked_directories_are_never_claimed() {
        with_dirs(|dirs, saved| {
            let original = settings::ensure_writable(&dirs.install.join("instances/test")).unwrap();
            let next = dirs.allocate(&saved, "test").unwrap();
            assert_ne!(original, next);
            assert!(!original.join(MARKER).exists());
            assert!(
                dirs.deletable(&saved, &instance("test", &original))
                    .is_err()
            );
            let outside = dirs
                .custom(&saved, "manual", &dirs.install.join("other"))
                .unwrap();
            fs::File::create_new(outside.join(MARKER)).unwrap();
            assert!(
                dirs.deletable(&saved, &instance("manual", &outside))
                    .is_err()
            );
            assert!(dirs.deletable(&saved, saved.active().unwrap()).is_err());
        });
    }

    #[test]
    fn fallback_instances_never_use_the_default_game_directory() {
        with_dirs(|dirs, saved| {
            fs::create_dir_all(dirs.install).unwrap();
            fs::write(dirs.install.join("instances"), b"occupied").unwrap();
            let dir = dirs.allocate(&saved, "test").unwrap();
            let expected =
                dunce::canonicalize(dirs.fallback.with_file_name("instances").join("test"))
                    .unwrap();
            assert_eq!(dir, expected);
            assert!(dirs.deletable(&saved, &instance("test", &dir)).is_ok());
            assert!(dirs.custom(&saved, "new", dirs.fallback).is_err());
            assert!(
                dirs.custom(&saved, "new", &dirs.install.join("game/saves"))
                    .is_err()
            );
            assert!(dirs.check_default(&saved, "new").is_err());
            assert!(dirs.check_default(&saved, "默认").is_ok());
        });
    }

    #[test]
    fn nested_or_shared_directories_block_both_assignment_and_deletion() {
        with_dirs(|dirs, mut saved| {
            let path = dirs.allocate(&saved, "A").unwrap();
            let a = instance("A", &path);
            saved.instances.push(a.clone());
            for other in [
                path.clone(),
                path.join("subdir"),
                path.parent().unwrap().to_owned(),
            ] {
                assert!(dirs.custom(&saved, "B", &other).is_err());
                saved.instances.push(instance("B", &other));
                assert!(dirs.deletable(&saved, &a).is_err());
                saved.instances.pop();
            }
            assert!(!path.join("subdir").exists());
        });
    }

    #[cfg(unix)]
    #[test]
    fn aliases_and_symlink_substitutions_do_not_allow_deletion() {
        use std::os::unix::fs::symlink;

        with_dirs(|dirs, mut saved| {
            let owned = dirs.allocate(&saved, "owned").unwrap();
            let alias = dirs.install.join("alias");
            symlink(&owned, &alias).unwrap();
            saved
                .instances
                .push(instance("other", &alias.join("child")));
            assert!(dirs.deletable(&saved, &instance("owned", &owned)).is_err());
            saved.instances.pop();
            let substituted = dirs.install.join("instances/link");
            symlink(&owned, &substituted).unwrap();
            assert!(
                dirs.deletable(&saved, &instance("link", &substituted))
                    .is_err()
            );
        });
    }
}
