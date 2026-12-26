// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! Java 安装探测与选择。
//!
//! 探测顺序即优先级：显式指定 → `JAVA_HOME` → `PATH` → 启动器自管目录 → 平台常见安装目录。
//! 同版本按探测顺序挑选。手动指定可执行文件时不进行自动探测。

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::AsyncReadExt;

use crate::version::{
    JavaVersion, parse_java_version, parse_java_version_output, parse_release_file,
};

/// 安装来源。用于向用户解释「为什么选中了这个 Java」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JavaSource {
    /// 实例或全局设置中显式指定。
    Explicit,
    /// 由 `JAVA_HOME` 环境变量指定。
    JavaHome,
    /// 由 `PATH` 中的 `java` 反推。
    Path,
    /// 启动器自行下载管理的运行时。
    Managed,
    /// 平台常见安装目录中扫描到。
    PlatformDirectory,
}

/// 一个可用的 Java 安装。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JavaInstallation {
    /// JDK / JRE 根目录。
    pub home: PathBuf,
    /// 可执行文件完整路径。
    pub executable: PathBuf,
    /// 版本。
    pub version: JavaVersion,
    /// 来源。
    pub source: JavaSource,
}

/// 游戏和安装器的 Java 版本要求。两者都传入游戏元数据声明的 Java 主版本。
#[derive(Debug, Clone, Copy)]
pub enum JavaRequirement {
    /// 启动游戏时，绝不降到游戏要求的版本以下。
    Game(u32),
    /// Forge / NeoForge 安装时优先与游戏一致，允许单独使用 Java 8+。
    Installer(u32),
}

impl JavaRequirement {
    fn minimum(self) -> u32 {
        match self {
            Self::Game(required) => required,
            Self::Installer(_) => 8,
        }
    }

    /// 从自动探测结果中选出合适的运行时。
    #[must_use]
    pub fn select(self, candidates: &[JavaInstallation]) -> Option<&JavaInstallation> {
        match self {
            Self::Game(required) => select(candidates, required),
            Self::Installer(preferred) => {
                let minimum = self.minimum();
                select(candidates, preferred.max(minimum)).or_else(|| {
                    // 只有低于游戏要求的版本时，较新的 JVM 更有可能支持新版 processor。
                    candidates
                        .iter()
                        .filter(|jdk| jdk.version.major >= minimum)
                        .min_by_key(|jdk| std::cmp::Reverse(jdk.version.major))
                })
            }
        }
    }
}

/// Java 选择失败的原因。
#[derive(Debug, thiserror::Error)]
pub enum SelectionError {
    /// 手动指定的文件不存在或无法读取版本。
    #[error("无法识别指定的 Java：{0}，请重新选择 Java 可执行文件或改为自动选择")]
    InvalidExecutable(PathBuf),
    /// 显式指定的版本过低，不能静默改用另一份安装。
    #[error("指定的 Java {0} 低于所需的 Java {1}，请更换或改为自动选择")]
    TooOld(JavaVersion, u32),
    /// 所有自动探测到的安装都不满足版本要求。
    #[error("需要 Java {0} 或更高版本，本机探测到：{1}")]
    Unavailable(u32, String),
}

/// 按设置选择 Java。只在没有手动指定时扫描本机，避免指定失效后悄悄换成另一份安装。
pub fn resolve_java(
    explicit: Option<&Path>,
    managed_root: Option<&Path>,
    requirement: JavaRequirement,
) -> Result<JavaInstallation, SelectionError> {
    let minimum = requirement.minimum();
    if let Some(path) = explicit {
        let java = inspect_executable(path)
            .ok_or_else(|| SelectionError::InvalidExecutable(path.to_path_buf()))?;
        if java.version.major < minimum {
            return Err(SelectionError::TooOld(java.version, minimum));
        }
        return Ok(java);
    }

    let candidates = detect(&[], managed_root);
    requirement.select(&candidates).cloned().ok_or_else(|| {
        let found = if candidates.is_empty() {
            "（无）".to_owned()
        } else {
            candidates
                .iter()
                .map(|jdk| jdk.version.raw.as_str())
                .collect::<Vec<_>>()
                .join(", ")
        };
        SelectionError::Unavailable(minimum, found)
    })
}

/// 当前平台的 Java 可执行文件名。
#[must_use]
pub const fn java_executable_name() -> &'static str {
    if cfg!(windows) { "java.exe" } else { "java" }
}

/// 由根目录推出可执行文件路径。
#[must_use]
pub fn java_executable(home: &Path) -> PathBuf {
    home.join("bin").join(java_executable_name())
}

/// 目录是否是有效的 Java 根目录（存在 `bin/java`）。
#[must_use]
pub fn is_java_home(home: &Path) -> bool {
    java_executable(home).is_file()
}

/// 检查目录并读取版本，得到可用的安装。
///
/// 版本读取失败时返回 `None`：没有版本的安装无法参与匹配，
/// 保留它只会让后续逻辑需要处理一堆 `Option`。
#[must_use]
pub fn inspect(home: &Path, source: JavaSource) -> Option<JavaInstallation> {
    let executable = java_executable(home);
    if !executable.is_file() {
        return None;
    }
    let version = read_version(home, &executable)?;
    Some(JavaInstallation {
        home: home.to_path_buf(),
        executable,
        version,
        source,
    })
}

/// 手动指定的是文件，不可反推出同目录里的另一份可执行文件替代它。
fn inspect_executable(path: &Path) -> Option<JavaInstallation> {
    let executable = std::path::absolute(path).ok()?;
    let name = executable.file_name()?.to_str()?;
    let is_java = if cfg!(windows) {
        name.eq_ignore_ascii_case("java.exe") || name.eq_ignore_ascii_case("javaw.exe")
    } else {
        name == "java"
    };
    if !is_java || !executable.is_file() {
        return None;
    }
    // /usr/bin/java 等符号链接需要从目标安装读取 release，执行时保留用户指定的路径。
    let target = std::fs::canonicalize(&executable).ok()?;
    let home = target.parent()?.parent()?;
    let version = read_version(home, &executable)?;
    Some(JavaInstallation {
        home: home.to_path_buf(),
        executable,
        version,
        source: JavaSource::Explicit,
    })
}

/// 在给定根目录下寻找 Java 安装。
///
/// 根目录本身就是一个 Java 根目录时直接返回它；否则扫描其直接子目录，
/// 并兼容 macOS 的 `*.jdk/Contents/Home` 结构。
#[must_use]
pub fn discover_in(root: &Path) -> Vec<PathBuf> {
    discover(root, None)
}

fn discover(root: &Path, managed_platform: Option<&str>) -> Vec<PathBuf> {
    if is_java_home(root) {
        return vec![root.to_path_buf()];
    }

    let Ok(entries) = std::fs::read_dir(root) else {
        return Vec::new();
    };

    let mut children: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .collect();
    // 排序保证探测结果稳定，便于测试与问题复现。
    children.sort();

    let mut homes = Vec::new();
    for child in children {
        if is_java_home(&child) {
            homes.push(child);
            continue;
        }
        let bundle_home = child.join("Contents").join("Home");
        if is_java_home(&bundle_home) {
            homes.push(bundle_home);
        }
        // install_runtime 写入 runtime/<组件>/<平台>，不加载其他平台的二进制。
        if let Some(platform) = managed_platform {
            let home = child.join(platform);
            if is_java_home(&home) {
                homes.push(home);
            }
        }
    }
    homes
}

/// 探测本机可用的 Java 安装。
///
/// `explicit` 是用户显式指定的根目录（实例级或全局设置），优先级最高。
/// `managed_root` 是启动器自管运行时的父目录。
#[must_use]
pub fn detect(explicit: &[PathBuf], managed_root: Option<&Path>) -> Vec<JavaInstallation> {
    let mut candidates: Vec<(PathBuf, JavaSource)> = Vec::new();

    for home in explicit {
        candidates.push((home.clone(), JavaSource::Explicit));
    }
    if let Some(home) = std::env::var_os("JAVA_HOME") {
        candidates.push((PathBuf::from(home), JavaSource::JavaHome));
    }
    for home in path_candidates() {
        candidates.push((home, JavaSource::Path));
    }
    if let Some(root) = managed_root {
        for home in discover(root, crate::runtime::runtime_platform_key()) {
            candidates.push((home, JavaSource::Managed));
        }
    }
    for root in platform_roots() {
        for home in discover_in(&root) {
            candidates.push((home, JavaSource::PlatformDirectory));
        }
    }

    let mut installations = Vec::new();
    let mut seen: Vec<PathBuf> = Vec::new();

    for (home, source) in candidates {
        // 同一份安装可能通过多条路径被发现（例如 JAVA_HOME 同时出现在 PATH 里）。
        let identity =
            std::fs::canonicalize(java_executable(&home)).unwrap_or_else(|_| home.clone());
        if seen.contains(&identity) {
            continue;
        }
        if let Some(installation) = inspect(&home, source) {
            seen.push(identity);
            installations.push(installation);
        }
    }

    installations
}

/// 为指定主版本挑选安装。
///
/// 规则：**精确匹配优先**，否则取「不低于要求的最低版本」。
/// 绝不向下兼容——用 Java 17 跑要求 25 的版本不会降级运行，而是直接报错，
/// 与其让用户在游戏里看到莫名其妙的异常，不如在启动前明确失败。
#[must_use]
pub fn select(
    installations: &[JavaInstallation],
    required_major: u32,
) -> Option<&JavaInstallation> {
    if let Some(exact) = installations
        .iter()
        .find(|installation| installation.version.major == required_major)
    {
        return Some(exact);
    }

    installations
        .iter()
        .filter(|installation| installation.version.major > required_major)
        .min_by_key(|installation| installation.version.major)
}

/// 平台常见安装根目录。
#[must_use]
pub fn platform_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();

    if cfg!(windows) {
        for variable in ["ProgramFiles", "ProgramFiles(x86)", "ProgramData"] {
            let Some(base) = std::env::var_os(variable) else {
                continue;
            };
            let base = PathBuf::from(base);
            for vendor in [
                "Java",
                "Eclipse Adoptium",
                "Eclipse Foundation",
                "Zulu",
                "Microsoft",
            ] {
                roots.push(base.join(vendor));
            }
        }
    } else if cfg!(target_os = "macos") {
        roots.push(PathBuf::from("/Library/Java/JavaVirtualMachines"));
        roots.push(PathBuf::from("/System/Library/Java/JavaVirtualMachines"));
    } else {
        roots.push(PathBuf::from("/usr/lib/jvm"));
        roots.push(PathBuf::from("/usr/java"));
    }

    roots.retain(|root| root.is_dir());
    roots
}

/// 从 `PATH` 反推 Java 根目录。
fn path_candidates() -> Vec<PathBuf> {
    let Some(path) = std::env::var_os("PATH") else {
        return Vec::new();
    };

    std::env::split_paths(&path)
        .filter_map(|entry| path_java_home(&entry))
        .collect()
}

// PATH 里的 java 常常是指向真实 JDK 的链接。解析它才能复用 release，
// 也能识别链接所在目录并非 bin 的安装。
fn path_java_home(entry: &Path) -> Option<PathBuf> {
    let executable = entry.join(java_executable_name());
    if !executable.is_file() {
        return None;
    }
    if let Ok(target) = std::fs::canonicalize(&executable)
        && let Some(home) = target.parent().and_then(Path::parent)
        && is_java_home(home)
    {
        return Some(home.to_owned());
    }
    entry.parent().map(Path::to_path_buf)
}

/// 读取安装版本：优先 `release` 文件，失败再执行 `java -version`。
fn read_version(home: &Path, executable: &Path) -> Option<JavaVersion> {
    if let Ok(content) = std::fs::read_to_string(home.join("release"))
        && let Some(raw) = parse_release_file(&content)
        && let Some(version) = parse_java_version(&raw)
    {
        return Some(version);
    }
    version_from_process(executable, Duration::from_secs(5))
}

/// 同步探测也可能从已有 Tokio 运行时调用。只在缺少 release 时启动独立线程，
/// 避免在现有运行时中嵌套 block_on，或被失去响应的 Java 一直卡住。
fn version_from_process(executable: &Path, timeout: Duration) -> Option<JavaVersion> {
    let executable = executable.to_owned();
    std::thread::Builder::new()
        .name("java-version".to_owned())
        .spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .ok()?
                .block_on(probe_version(&executable, timeout))
        })
        .ok()?
        .join()
        .ok()?
}

async fn probe_version(executable: &Path, timeout: Duration) -> Option<JavaVersion> {
    let mut command = tokio::process::Command::new(executable);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    let mut child = command
        .arg("-version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    // 两个输出流都要同时读取，超时也覆盖子进程结束后管道仍未关闭的情况。
    let mut stdout = child.stdout.take()?.take(64 * 1024);
    let mut stderr = child.stderr.take()?.take(64 * 1024);
    let mut out = Vec::new();
    let mut err = Vec::new();
    let read = async {
        tokio::try_join!(
            child.wait(),
            stdout.read_to_end(&mut out),
            stderr.read_to_end(&mut err)
        )
    };
    let Ok(Ok((status, _, _))) = tokio::time::timeout(timeout, read).await else {
        let _ = child.kill().await;
        return None;
    };
    if !status.success() {
        return None;
    }

    // 版本信息写到 stderr 是 Java 的长期行为；部分发行版也会写 stdout，两者都尝试。
    let stderr = String::from_utf8_lossy(&err);
    let stdout = String::from_utf8_lossy(&out);

    parse_java_version_output(&stderr).or_else(|| parse_java_version_output(&stdout))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn path_links_find_the_jdk_release_file_even_outside_bin() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path().join("jdk");
        let links = dir.path().join("links");
        std::fs::create_dir_all(home.join("bin")).unwrap();
        std::fs::create_dir_all(&links).unwrap();
        std::fs::write(home.join("bin/java"), b"").unwrap();
        std::os::unix::fs::symlink(home.join("bin/java"), links.join("java")).unwrap();
        assert_eq!(path_java_home(&links), Some(home.canonicalize().unwrap()));
    }

    // 并发 fork 时，子进程可能短暂继承另一个测试写脚本的文件描述符，
    // 导致后者执行脚本时报 ETXTBSY。写入和启动都要在锁内完成。
    static JAVA_SCRIPT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn fake_java(dir: &Path, script: &str) -> PathBuf {
        let file = dir.join("java");
        std::fs::write(&file, format!("#!/bin/sh\n{script}\n")).expect("写入模拟 Java");
        std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755))
            .expect("可执行权限");
        file
    }

    #[tokio::test]
    async fn process_probe_works_inside_a_runtime_and_requires_success() {
        let _guard = JAVA_SCRIPT_LOCK.lock().unwrap();
        let dir = tempfile::tempdir().unwrap();
        for (redirect, code) in [("", 0), (">&2", 0), ("", 1)] {
            let script = format!(
                r#"echo 'openjdk version "21.0.1"' {redirect}
exit {code}"#
            );
            let path = fake_java(dir.path(), &script);
            let result = version_from_process(&path, Duration::from_secs(2));
            assert_eq!(
                result.map(|version| version.major),
                (code == 0).then_some(21)
            );
        }
    }

    #[test]
    fn process_probe_times_out_and_reaps_a_hung_java() {
        let _guard = JAVA_SCRIPT_LOCK.lock().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let path = fake_java(dir.path(), "exec sleep 10");
        let start = std::time::Instant::now();
        assert!(version_from_process(&path, Duration::from_millis(150)).is_none());
        assert!(start.elapsed() < Duration::from_secs(5));
    }
}
