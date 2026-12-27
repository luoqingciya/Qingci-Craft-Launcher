// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 基于 reqwest 与本地文件系统的下载实现。
//!
//! 关键约束：
//!
//! 1. **先写 `.part` 再原子重命名**。中途失败或被取消时，最终路径上永远不会出现半截文件；
//!    下次启动的完整性检查因此可以信任「文件存在」这一事实。
//! 2. **落地路径不得越出游戏目录**。`version.json` 来自网络，若其中出现 `../` 或绝对路径，
//!    不加拦截就等于给了对方任意写文件的能力。
//! 3. **边下边算哈希**。避免为了校验把几十 MB 的文件再读一遍。

use std::borrow::Cow;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

use crate::executor::{DownloadError, DownloadOps};
use crate::plan::DownloadTask;
use crate::retry::is_retryable_status;
use crate::source::{DownloadSource, SourceHealth, SourceUsage, is_bmclapi};
use crate::verify::Sha1Hasher;

/// 建立连接的超时。不设整体超时：大文件传输耗时本就不可预估。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);

/// 还有其他来源时限制等待响应头的时间。正文仍可持续下载，不设总时限。
const FIRST_RESPONSE_TIMEOUT: Duration = Duration::from_secs(5);

/// 读取本地文件校验时的缓冲区大小。
const VERIFY_BUFFER: usize = 64 * 1024;

/// 基于 HTTP 与本地文件系统的下载器。
#[derive(Debug, Clone)]
pub struct HttpDownloader {
    client: reqwest::Client,
    game_dir: PathBuf,
    source: DownloadSource,
    health: Arc<SourceHealth>,
    usage: Arc<Mutex<SourceUsage>>,
}

impl HttpDownloader {
    /// 以默认客户端配置创建下载器（自动选择）。
    pub fn new(game_dir: impl Into<PathBuf>) -> Result<Self, DownloadError> {
        Self::with_source(game_dir, DownloadSource::default())
    }

    /// 以指定下载源创建下载器。
    pub fn with_source(
        game_dir: impl Into<PathBuf>,
        source: DownloadSource,
    ) -> Result<Self, DownloadError> {
        let client = reqwest::Client::builder()
            .connect_timeout(CONNECT_TIMEOUT)
            .read_timeout(Duration::from_secs(30))
            .user_agent(concat!("QingciCraftLauncher/", env!("CARGO_PKG_VERSION")))
            .build()
            .map_err(|error| DownloadError::Network(error.to_string()))?;
        Ok(Self::with_client(client, game_dir).using(source))
    }

    /// 换一个下载源。
    ///
    /// 下载器是克隆出去的（安装任务各自持有一份），所以用「生成新的」而不是
    /// 改字段——避免改到别的任务手里那份。
    #[must_use]
    pub fn using(mut self, source: DownloadSource) -> Self {
        if self.source != source {
            self.health = Arc::default();
            self.usage = Arc::default();
            self.source = source;
        }
        self
    }

    /// 当前下载源。
    #[must_use]
    pub fn source(&self) -> DownloadSource {
        self.source
    }

    /// 同一安装或启动任务共享统计，不受后台刷新列表影响。
    #[must_use]
    pub fn for_install(&self) -> Self {
        Self {
            usage: Arc::default(),
            ..self.clone()
        }
    }

    /// 从任务开始至今成功使用过的下载源。
    #[must_use]
    pub fn source_usage(&self) -> SourceUsage {
        *self.usage.lock().unwrap_or_else(|err| err.into_inner())
    }

    fn candidates<'a>(&self, url: &'a str, mirror: Option<&'a str>) -> Vec<Cow<'a, str>> {
        let mut urls = match mirror {
            Some(other) => self.source.ordered(url, Some(Cow::Borrowed(other))),
            None => self.source.candidates(url),
        };
        if urls.len() > 1 && self.health.prefer_backup(url) {
            urls.reverse();
        }
        urls
    }

    fn record_success(
        &self,
        url: &str,
        mirrored: bool,
        paired: bool,
        reason: Option<&'static str>,
    ) {
        let backup = paired && mirrored != (self.source == DownloadSource::Bmclapi);
        if paired && (reason.is_some() || !backup) {
            self.health.record(url, backup);
        }
        let mut usage = self.usage.lock().unwrap_or_else(|err| err.into_inner());
        usage.original |= !mirrored;
        usage.bmclapi |= mirrored;
        if let Some(reason) = reason {
            usage.fallback = Some(reason);
        } else if backup && usage.fallback.is_none() {
            usage.fallback = Some("首选源近期不可用");
        }
    }

    // 探测长度等不消费响应体的请求不计入下载来源。
    async fn send_first_ok<F>(
        &self,
        url: &str,
        build: F,
    ) -> Result<reqwest::Response, DownloadError>
    where
        F: Fn(&reqwest::Client, &str) -> reqwest::RequestBuilder,
    {
        let mut last = None;
        let mut urls = self.candidates(url, None).into_iter();
        while let Some(candidate) = urls.next() {
            let request = build(&self.client, candidate.as_ref());
            match send(request, !urls.as_slice().is_empty()).await {
                Ok(response) => return Ok(response),
                Err(error) => last = Some(error),
            }
        }
        Err(last.unwrap_or_else(no_source))
    }

    /// 使用外部提供的客户端创建下载器（便于复用连接池或注入测试配置）。
    #[must_use]
    pub fn with_client(client: reqwest::Client, game_dir: impl Into<PathBuf>) -> Self {
        Self {
            client,
            game_dir: game_dir.into(),
            source: DownloadSource::default(),
            health: Arc::default(),
            usage: Arc::default(),
        }
    }

    /// 游戏目录。
    #[must_use]
    pub fn game_dir(&self) -> &Path {
        &self.game_dir
    }

    /// 把计划中的相对路径解析为绝对路径，并拒绝任何越界路径。
    pub fn resolve(&self, relative: &str) -> Result<PathBuf, DownloadError> {
        let candidate = Path::new(relative);

        if candidate.is_absolute() {
            return Err(DownloadError::UnsafePath(relative.to_owned()));
        }
        // 只接受普通路径段：拒绝 `..`、盘符前缀与根目录。
        if !candidate
            .components()
            .all(|component| matches!(component, Component::Normal(_) | Component::CurDir))
        {
            return Err(DownloadError::UnsafePath(relative.to_owned()));
        }

        let mut path = self.game_dir.clone();
        for component in candidate.components() {
            if let Component::Normal(part) = component {
                path.push(part);
            }
        }
        Ok(path)
    }

    /// 读取 UTF-8 文本，连接或正文读取失败时尝试其他来源。
    pub async fn fetch_text(&self, url: &str) -> Result<String, DownloadError> {
        self.fetch_text_checked(url, |text| Ok(text.to_owned()))
            .await
    }

    /// 在选定来源前完成解析或摘要校验。即使 HTTP 成功，错误内容也会触发换源。
    pub async fn fetch_text_checked<T, E>(
        &self,
        url: &str,
        check: impl Fn(&str) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<DownloadError>,
    {
        self.fetch_checked(url, None, None, &[], |_, bytes| check(decode(&bytes)?))
            .await
    }

    /// 构建列表有独立的镜像接口。回调首参指明本次是否为镜像格式。
    pub async fn fetch_text_pair_checked<T, E>(
        &self,
        url: &str,
        mirror: &str,
        check: impl Fn(bool, &str) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<DownloadError>,
    {
        self.fetch_checked(url, Some(mirror), None, &[], |mirrored, bytes| {
            check(mirrored, decode(&bytes)?)
        })
        .await
    }

    /// 对需要在内存中验证的构件，在同一轮里尝试所有来源。
    pub async fn fetch_bytes_checked<T, E>(
        &self,
        url: &str,
        user_agent: &str,
        check: impl Fn(Vec<u8>) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<DownloadError>,
    {
        self.fetch_checked(url, None, Some(user_agent), &[], |_, bytes| check(bytes))
            .await
    }

    async fn fetch_checked<T, E>(
        &self,
        url: &str,
        mirror: Option<&str>,
        user_agent: Option<&str>,
        headers: &[(&str, &str)],
        check: impl Fn(bool, Vec<u8>) -> Result<T, E>,
    ) -> Result<T, E>
    where
        E: From<DownloadError>,
    {
        let policy = crate::retry::RetryPolicy::default();
        let mut attempt = 1;
        loop {
            // 自带请求头可能含仓库凭据，只交给调用方指定的服务。
            let urls = if headers.is_empty() {
                self.candidates(url, mirror)
            } else {
                vec![Cow::Borrowed(url)]
            };
            let paired = urls.len() > 1;
            let mut reason = None;
            let mut retry = false;
            let mut last = None;
            for candidate in urls {
                let mirrored = candidate.as_ref() != url || (!paired && is_bmclapi(url));
                match self
                    .fetch_bytes_once(&candidate, user_agent, headers, paired && reason.is_none())
                    .await
                {
                    Ok(bytes) => match check(mirrored, bytes) {
                        Ok(value) => {
                            self.record_success(url, mirrored, paired, reason);
                            return Ok(value);
                        }
                        Err(error) => {
                            reason = Some("内容校验失败");
                            last = Some(error);
                        }
                    },
                    Err(error) => {
                        reason = Some("请求失败");
                        // 备选源的 404 不能覆盖首选源的限流/超时，避免界面误清加载器。
                        if !retry || error.is_retryable() {
                            retry = error.is_retryable();
                            last = Some(error.into());
                        }
                    }
                }
            }
            if let Some(delay) = policy.delay_for(attempt).filter(|_| retry) {
                tokio::time::sleep(delay).await;
                attempt += 1;
            } else {
                return Err(last.unwrap_or_else(|| no_source().into()));
            }
        }
    }

    /// 探测远端文件大小。
    ///
    /// 某些清单只给下载地址、不给大小（Fabric 的 loader 构件就是这样）。缺了大小，
    /// [`DownloadOps::is_present`] 就无法判断本地文件是否完整，会导致每次启动都重下。
    ///
    /// 先发 HEAD；拿不到有效长度时退到 `Range: bytes=0-0` 读 `Content-Range`。
    /// 这个兜底不是理论情况：Cloudflare 对分块传输的响应不给 `Content-Length`，
    /// 而 Fabric 的元数据与 maven 都在 Cloudflare 后面。
    pub async fn fetch_size(&self, url: &str) -> Result<u64, DownloadError> {
        if let Ok(size) = self.head_size(url).await
            && size > 0
        {
            return Ok(size);
        }
        self.ranged_size(url).await
    }

    /// 用 HEAD 请求取 `Content-Length`。
    async fn head_size(&self, url: &str) -> Result<u64, DownloadError> {
        let response = self
            .send_first_ok(url, |client, url| client.head(url))
            .await?;

        // 服务端可以不返回 Content-Length（分块传输）。此时明确失败，
        // 让调用方走兜底，而不是返回 0 让上层误以为文件是空的。
        response
            .content_length()
            .filter(|size| *size > 0)
            .ok_or_else(|| DownloadError::Other("响应未提供有效的 Content-Length".to_owned()))
    }

    /// 用单字节范围请求读总长度。
    async fn ranged_size(&self, url: &str) -> Result<u64, DownloadError> {
        let response = self
            .send_first_ok(url, |client, url| {
                client.get(url).header(reqwest::header::RANGE, "bytes=0-0")
            })
            .await?;

        let status = response.status();
        // 服务端忽略 Range 时返回 200 与完整内容，此时长度就写在 Content-Length 里。
        if status == reqwest::StatusCode::OK {
            return response
                .content_length()
                .filter(|size| *size > 0)
                .ok_or_else(|| DownloadError::Other("响应未提供有效的 Content-Length".to_owned()));
        }

        let header = response
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|value| value.to_str().ok())
            .ok_or_else(|| DownloadError::Other("响应未提供 Content-Range".to_owned()))?;

        parse_content_range_total(header)
            .ok_or_else(|| DownloadError::Other(format!("无法解析 Content-Range：{header}")))
    }

    /// 直接请求给定地址一次，不换源、不重试。用于 Modrinth 和手动测速。
    pub async fn fetch_text_with_user_agent(
        &self,
        url: &str,
        user_agent: &str,
    ) -> Result<String, DownloadError> {
        let bytes = self
            .fetch_bytes_once(url, Some(user_agent), &[], false)
            .await?;
        String::from_utf8(bytes).map_err(|error| DownloadError::Other(error.to_string()))
    }

    /// 直接读取有大小上限的公开数据，如译名清单和数据包，不切换游戏镜像。
    ///
    /// 先检查已知长度，分块传输或长度声明不可靠时仍逐块限制实际接收的字节数。
    pub async fn fetch_bytes_limited(
        &self,
        url: &str,
        user_agent: &str,
        max_bytes: usize,
    ) -> Result<Vec<u8>, DownloadError> {
        let request = self
            .client
            .get(url)
            .header(reqwest::header::USER_AGENT, user_agent);
        let response = send(request, false).await?;
        let too_large = || DownloadError::Other(format!("响应超过 {max_bytes} 字节上限"));
        if response
            .content_length()
            .is_some_and(|n| n > max_bytes as u64)
        {
            return Err(too_large());
        }

        let mut body = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| DownloadError::Network(error.to_string()))?;
            if chunk.len() > max_bytes - body.len() {
                return Err(too_large());
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }

    /// 带额外请求头的文本请求。凭据仅用于指定请求，不能设成客户端默认头。
    pub async fn fetch_text_with_headers(
        &self,
        url: &str,
        user_agent: &str,
        headers: &[(&str, &str)],
    ) -> Result<String, DownloadError> {
        let bytes = self
            .fetch_bytes_with_headers(url, user_agent, headers)
            .await?;
        String::from_utf8(bytes).map_err(|error| DownloadError::Other(error.to_string()))
    }

    /// 返回原始字节。带凭据的请求始终只使用指定入口。
    pub async fn fetch_bytes_with_headers(
        &self,
        url: &str,
        user_agent: &str,
        headers: &[(&str, &str)],
    ) -> Result<Vec<u8>, DownloadError> {
        self.fetch_checked(url, None, Some(user_agent), headers, |_, bytes| Ok(bytes))
            .await
    }

    async fn fetch_bytes_once(
        &self,
        url: &str,
        user_agent: Option<&str>,
        headers: &[(&str, &str)],
        has_backup: bool,
    ) -> Result<Vec<u8>, DownloadError> {
        let mut request = self.client.get(url);
        if let Some(agent) = user_agent {
            request = request.header(reqwest::header::USER_AGENT, agent);
        } else if has_backup {
            // 仅清单类文本用默认 UA。某些节点立即返回 200，正文却迟迟传不完。
            // 限制这一类请求的首选源总时长，安装器和流式文件不受此限制。
            request = request.timeout(Duration::from_secs(8));
        }
        for (name, value) in headers {
            request = request.header(*name, *value);
        }
        let response = send(request, has_backup).await?;
        response
            .bytes()
            .await
            .map(|bytes| bytes.to_vec())
            .map_err(|err| DownloadError::Network(err.to_string()))
    }

    /// 主动校验磁盘上的文件是否与期望摘要一致。
    ///
    /// 与 [`DownloadOps::is_present`] 的区别：本方法**总是**做完整哈希，
    /// 供「修复文件」这类用户主动触发的场景使用。
    pub async fn verify_file(&self, relative: &str, expected_sha1: &str) -> bool {
        let Ok(path) = self.resolve(relative) else {
            return false;
        };
        hash_file(path, None)
            .await
            .is_some_and(|digest| digest.eq_ignore_ascii_case(expected_sha1))
    }

    /// 下载到 `.part` 临时文件并校验，不负责重命名。
    ///
    /// 按下载源顺序逐个尝试，**校验失败也会换下一个源**。
    async fn download_to_part(
        &self,
        task: &DownloadTask,
        part: &Path,
    ) -> Result<(), DownloadError> {
        let mut last_error: Option<DownloadError> = None;

        let urls = self.candidates(&task.url, None);
        let paired = urls.len() > 1;
        let mut reason = None;
        for candidate in urls {
            let is_mirror = candidate.as_ref() != task.url || (!paired && is_bmclapi(&task.url));
            match self
                .download_one(&candidate, task, part, paired && reason.is_none())
                .await
            {
                Ok(()) => {
                    self.record_success(&task.url, is_mirror, paired, reason);
                    return Ok(());
                }
                // 本地问题换源也解决不了，立刻放弃。
                Err(error @ (DownloadError::Io(_) | DownloadError::UnsafePath(_))) => {
                    return Err(error);
                }
                // 连接失败、失败状态码、摘要不符——都可能是这个源的问题，换下一个。
                Err(error) => {
                    reason = Some(if matches!(error, DownloadError::Checksum(_)) {
                        "内容校验失败"
                    } else {
                        "请求失败"
                    });
                    // 备选源可能还没同步。它的 404 不应阻止执行器重试原站的临时故障。
                    if last_error.is_none() || error.is_retryable() {
                        last_error = Some(error);
                    }
                }
            }
        }

        Err(last_error.unwrap_or_else(no_source))
    }

    /// 从**一个**地址下载并校验；候选顺序由 [`Self::download_to_part`] 负责。
    async fn download_one(
        &self,
        url: &str,
        task: &DownloadTask,
        part: &Path,
        has_backup: bool,
    ) -> Result<(), DownloadError> {
        let response = send(self.client.get(url), has_backup).await?;
        let mut file = tokio::fs::File::create(part)
            .await
            .map_err(|error| DownloadError::Io(error.to_string()))?;
        let mut hasher = Sha1Hasher::new();
        let mut written: u64 = 0;
        let mut stream = response.bytes_stream();

        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|error| DownloadError::Network(error.to_string()))?;
            hasher.update(&chunk);
            file.write_all(&chunk)
                .await
                .map_err(|error| DownloadError::Io(error.to_string()))?;
            written += chunk.len() as u64;
        }

        file.flush()
            .await
            .map_err(|error| DownloadError::Io(error.to_string()))?;
        drop(file);

        // 长度不符通常意味着响应被截断，按网络问题处理并重试。
        if written != task.size {
            return Err(DownloadError::Network(format!(
                "长度不符：期望 {} 字节，实际 {written} 字节",
                task.size
            )));
        }

        if !hasher.finish_and_verify(&task.sha1) {
            return Err(DownloadError::Checksum(task.path.clone()));
        }

        Ok(())
    }
}

#[async_trait]
impl DownloadOps for HttpDownloader {
    /// 判断文件是否已就绪。
    ///
    /// 先比大小（廉价，能挡住截断），再比 SHA-1（较贵，但能挡住内容被篡改或损坏）。
    /// 版本、库和资产都按相同规则验证，同名同大小的损坏文件也能修复。
    async fn is_present(&self, task: &DownloadTask) -> bool {
        let Ok(path) = self.resolve(&task.path) else {
            return false;
        };
        hash_file(path, Some(task.size))
            .await
            .is_some_and(|digest| digest.eq_ignore_ascii_case(&task.sha1))
    }

    async fn fetch_once(&self, task: &DownloadTask) -> Result<(), DownloadError> {
        let target = self.resolve(&task.path)?;
        let part = part_path(&target);

        if let Some(parent) = target.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .map_err(|error| DownloadError::Io(error.to_string()))?;
        }

        if let Err(error) = self.download_to_part(task, &part).await {
            // 失败时清掉半成品，避免下次被误认为「已下载」。
            let _ = tokio::fs::remove_file(&part).await;
            return Err(error);
        }

        // 同一目录内重命名：同文件系统上这是原子操作。
        tokio::fs::rename(&part, &target)
            .await
            .map_err(|error| DownloadError::Io(error.to_string()))
    }
}

fn no_source() -> DownloadError {
    DownloadError::Other("当前下载策略没有可用地址".to_owned())
}

async fn send(
    request: reqwest::RequestBuilder,
    has_backup: bool,
) -> Result<reqwest::Response, DownloadError> {
    let response = if has_backup {
        tokio::time::timeout(FIRST_RESPONSE_TIMEOUT, request.send())
            .await
            .map_err(|_| DownloadError::Network("等待响应超时".to_owned()))?
    } else {
        request.send().await
    }
    .map_err(|error| DownloadError::Network(error.to_string()))?;
    check_status(response.status())?;
    Ok(response)
}

fn decode(bytes: &[u8]) -> Result<&str, DownloadError> {
    std::str::from_utf8(bytes).map_err(|error| DownloadError::Other(error.to_string()))
}

fn part_path(target: &Path) -> PathBuf {
    let mut name = target.as_os_str().to_owned();
    name.push(".part");
    PathBuf::from(name)
}

// 一次阻塞任务完成文件检查、读取和摘要计算。逐块使用异步文件 API 时，
// 每次 read 都要往返线程池，启动时校验数千个资产会产生大量额外调度。
async fn hash_file(path: PathBuf, expected_size: Option<u64>) -> Option<String> {
    tokio::task::spawn_blocking(move || {
        let metadata = std::fs::metadata(&path).ok()?;
        if !metadata.is_file() || expected_size.is_some_and(|size| size != metadata.len()) {
            return None;
        }
        let mut file = std::fs::File::open(path).ok()?;
        let mut hasher = Sha1Hasher::new();
        let mut buffer = vec![0_u8; VERIFY_BUFFER];
        loop {
            match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => hasher.update(&buffer[..count]),
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => return None,
            }
        }
        Some(hasher.finish())
    })
    .await
    .ok()
    .flatten()
}

/// 把 HTTP 状态码转成可分类的错误。
fn check_status(status: reqwest::StatusCode) -> Result<(), DownloadError> {
    if status.is_success() {
        return Ok(());
    }
    let code = status.as_u16();
    Err(if is_retryable_status(code) {
        DownloadError::Network(format!("HTTP {code}"))
    } else {
        DownloadError::Other(format!("HTTP {code}"))
    })
}

/// 从 `Content-Range: bytes 0-0/12345` 里取出总长度。
///
/// `bytes 0-0/*` 表示总长未知，返回 `None`——调用方应把它当成失败，
/// 而不是猜一个数字。
fn parse_content_range_total(value: &str) -> Option<u64> {
    let (_, total) = value.rsplit_once('/')?;
    total.trim().parse().ok()
}

/// 需要自行处理状态码的请求方法。
///
/// 与 [`HttpDownloader::fetch_text`] 的区别：那个把非 2xx 当成错误返回，
/// 而 OAuth 这类协议的错误信息**就写在 4xx 的响应体里**（`authorization_pending`、
/// `expired_token` 等）。把状态码和响应体原样交出去，由调用方解释。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpMethod {
    /// GET。
    Get,
    /// POST。
    Post,
}

/// 请求体。
#[derive(Debug, Clone, Copy)]
pub enum RequestBody<'a> {
    /// 无请求体。
    Empty,
    /// `application/x-www-form-urlencoded`。
    Form(&'a [(&'a str, &'a str)]),
    /// `application/json`。
    Json(&'a serde_json::Value),
}

/// 原始响应：状态码 + 文本体。
#[derive(Debug, Clone)]
pub struct HttpResponse {
    /// HTTP 状态码。
    pub status: u16,
    /// 响应体文本。
    pub body: String,
}

impl HttpDownloader {
    /// 发送请求并原样返回状态码与响应体。
    ///
    /// `bearer` 非空时附加 `Authorization: Bearer <token>`。
    pub async fn request(
        &self,
        method: HttpMethod,
        url: &str,
        bearer: Option<&str>,
        body: RequestBody<'_>,
    ) -> Result<HttpResponse, DownloadError> {
        // 认证等协议请求始终直连调用方指定的服务。
        let mut request = match method {
            HttpMethod::Get => self.client.get(url),
            HttpMethod::Post => self.client.post(url),
        };

        if let Some(token) = bearer {
            request = request.bearer_auth(token);
        }

        request = match body {
            RequestBody::Empty => request,
            RequestBody::Form(fields) => request.form(fields),
            RequestBody::Json(value) => request.json(value),
        };

        let response = request
            .send()
            .await
            .map_err(|error| DownloadError::Network(error.to_string()))?;

        let status = response.status().as_u16();
        let body = response
            .text()
            .await
            .map_err(|error| DownloadError::Network(error.to_string()))?;

        Ok(HttpResponse { status, body })
    }
}
