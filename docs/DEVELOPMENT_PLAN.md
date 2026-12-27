# Qingci Craft Launcher 开发规划

> 文档状态：Draft v0.1 ｜ 最后更新：2026-10-29 ｜ 仓库：`luoqingciya/Qingci-Craft-Launcher`
> 本文档为项目立项基线。所有技术决策以本文为准；变更须走 PR 并同步更新本文件。
> 各 Phase 的实际完成情况见第 7 节；发布流程的现状见 8.2。

---

## 1. 项目定位

**一句话定义**：用 Tauri 2 + Rust 构建的跨平台、轻量级 Minecraft Java 版启动器。

### 1.1 设计目标（可度量，非口号）

| 维度 | 目标值 | 度量方式 |
|---|---|---|
| 安装包体积 | Windows NSIS ≤ 12 MB；macOS dmg ≤ 18 MB；Linux AppImage ≤ 25 MB | CI 产物大小断言 |
| 冷启动到可交互 | ≤ 1.5 s（SSD，二次启动） | 前端 `performance.now()` 埋点，CI 记录趋势 |
| 空闲内存占用 | ≤ 150 MB（含 WebView2 进程） | 手工基准，Release 前记录 |
| 支持平台 | Windows 10+ / macOS 12+ / Linux (glibc 2.31+) | CI 构建矩阵 + 手工冒烟 |
| 首次全量下载 | 与官方启动器持平（并发 16，实测受网络限制） | 日志统计耗时 |

### 1.2 非目标（明确排除，避免范围蔓延）

1. **不实现任何绕过正版验证的功能**。离线模式仅用于无网络环境与本地开发，UI 上必须显式标注"离线模式"。
2. **不分发 Minecraft 客户端本体、库文件、资源文件**。由启动器在运行时按下载源设置获取。
3. 不自建 Mod 分发站、不运营整合包仓库（仅消费 Modrinth / CurseForge 公开 API）。
4. 不做游戏内注入（Mod 运行是 loader 的职责，启动器只负责拼装 classpath 与参数）。
5. 不做游戏内叠加层（Overlay）、不修改客户端 jar。

### 1.3 合规基线

- 遵循 Minecraft EULA 与 Mojang 关于第三方启动器的公开指引。
- 账号登录只访问对应的官方服务。游戏与加载器下载可按设置使用 BMCLAPI，见第 3.5 节。
- 项目沿用已有 `LICENSE`（GPL-3.0）。依赖许可证由 `cargo-deny` 白名单管控；Tauri 生态（Apache-2.0 / MIT）与 GPLv3 兼容，无需特殊处理。

### 1.4 已确认决策（2026-10-24）

| # | 待决事项 | 结论 | 落地影响 |
|---|---|---|---|
| D1 | 是否支持 Forge / NeoForge | **支持** | Phase 4 保留对应 PR，拆为独立 PR 置于末尾；Fabric / Quilt 先行交付 |
| D2 | 前端框架 | **React 19** | 取代原 Svelte 5 方案；首屏 gzip 预算上调至 150 KB，换取生态与可维护性 |
| D3 | 是否先验证三平台打包链路 | **是** | Phase 0 先产出 `v0.0.1-alpha` 三平台安装包，再进入业务开发 |

---

## 2. 技术选型与依据

### 2.1 选型表

| 层次 | 选型 | 依据 |
|---|---|---|
| 应用框架 | **Tauri 2.12.x** | 复用系统 WebView（Windows 用 WebView2），Rust 后端常驻内存仅约 10 MB 量级，包体积远小于 Electron |
| 前端 | **React 19 + TypeScript + Vite + Tailwind CSS v4** | 生态成熟、类型定义完善、可维护性优先；配合路由级代码分割把首屏 gzip 控制在 150 KB 内（相对 12 MB 安装包影响 < 1.5%），体积代价可接受 |
| 异步运行时 | `tokio`（`rt-multi-thread`, `fs`, `process`, `sync`） | 下载并发与子进程管理是核心路径 |
| HTTP | `reqwest`（`rustls-tls`, `http2`, `gzip`） | 用 rustls 规避 OpenSSL，三平台交叉编译无需额外系统依赖 |
| 序列化 | `serde` + `serde_json` | Mojang 全部接口为 JSON |
| 校验 | `sha1`（RustCrypto） | Mojang 资源校验算法为 SHA-1 |
| 错误处理 | `thiserror`（库）/ `anyhow`（应用层） | 库层需要可分类错误，应用层只需上下文链 |
| 日志 | `tracing` + `tracing-subscriber` | 结构化 span，可同时落文件与推送到前端控制台 |
| 令牌存储 | `keyring-core` 和各平台存储库 | 走系统凭据库（Windows Credential Manager / macOS Keychain / Linux Secret Service），**不落明文** |
| 配置存储 | JSON 文件（`serde`） | 实例量级为个位数到几十，引入 SQLite 属于过度设计 |
| 单实例 / 自动更新 | `tauri-plugin-single-instance` / `tauri-plugin-updater` | 官方插件，签名校验内置 |
| 前端测试 | `vitest` + `@testing-library/react` | 与 Vite 同源，零额外构建配置 |
| E2E | WebdriverIO + `tauri-driver` | 官方推荐路径；仅 Windows/Linux 纳入 CI（macOS 需要额外辅助功能授权） |

### 2.2 上游实测数据（2026-10-24 采集，作为设计输入）

| 项目 | 实测值 | 对设计的影响 |
|---|---|---|
| `tauri` crate 最新稳定版 | **2.12.5**（2026-10-21 发布） | 锁 `2.12`，不使用 `3.0.0-alpha.5` |
| `tauri` 2.12.5 的 MSRV / edition | **Rust 1.90** / **edition 2024** | workspace 的 `rust-version` 与 `edition` 以此为准 |
| 官方最新正式版 | **26.3**（2026-09-15）；快照 `26.4-snapshot-5` | 版本号已是 `26.x` 新方案，**不得硬编码版本列表**，必须完全由 manifest 驱动 |
| 26.3 的 `javaVersion` | `majorVersion: 25`，`component: java-runtime-epsilon` | 需要按版本动态选择 JRE（8 / 17 / 21 / 25） |
| 26.3 依赖规模 | 114 个 libraries，client jar 39.6 MB，assetIndex `34` 合计 462 MB | 首次启动下载量约 500 MB，下载子系统是性能关键路径 |
| Temurin JRE 体积 | 25 → 55.8 MB；21 → 46.7 MB；17 → 41.8 MB；8 → 38.2 MB | JRE 必须按需下载、按版本隔离，不能捆绑进安装包 |
| Fabric loader 最新稳定版 | 0.20.1 | loader 支持走 meta API 即可，无需本地安装器 |
| 版本清单条目总数 | 920 | 全量清单约 1 MB 级，需本地缓存 + 条件请求 |

**结论**：Java 版本、库列表、参数模板三者都必须从 `version.json` 动态推导，任何硬编码都会在下一个版本失效。

---

## 3. 系统架构

### 3.1 分层

```
┌──────────────────────────────────────────────────────────────┐
│  React 19 + Vite（系统 WebView）                             │
│  Views: 版本列表 / 实例管理 / 账号 / 设置 / 控制台            │
└──────────────▲───────────────────────────┬───────────────────┘
               │ invoke(cmd)               │ emit(event)
┌──────────────┴───────────────────────────▼───────────────────┐
│  src-tauri：应用层                                           │
│  command handlers · AppState · 事件桥 · 托盘 · 单实例         │
│  职责边界：参数校验、状态编排、事件转发。不含业务算法。       │
└──────────────▲───────────────────────────┬───────────────────┘
               │                           │
┌──────────────┴───────────────────────────▼───────────────────┐
│  Rust 领域层（可脱离 UI 独立测试、可被 CLI 复用）             │
│  qcl-core  版本解析 · rules 求值 · 参数组装 · 实例 · 启动编排 │
│  qcl-net   并发下载 · SHA-1 校验 · 重试退避 · 进度上报        │
│  qcl-auth  微软 OAuth 设备码 · XBL/XSTS · 令牌生命周期        │
│  qcl-java  JRE 探测 · Mojang runtime 安装 · 版本匹配          │
└──────────────▲───────────────────────────┬───────────────────┘
               │                           │
        piston-meta · resources.download · api.minecraftservices · adoptium
```

**关键约束**：`src-tauri` 只做薄适配层。所有可测逻辑下沉到 `crates/`，保证在 CI 无 GUI 环境下可完整覆盖。

### 3.2 Crate 划分

| Crate | 职责 | 关键依赖 | 测试策略 |
|---|---|---|---|
| `qcl-core` | 领域模型、manifest 解析、rules 求值、classpath 组装、参数模板替换、实例管理 | serde, thiserror | 单测 + `insta` 快照（以 26.3 真实 json 为夹具） |
| `qcl-net` | 下载队列、并发控制、校验、重试、进度事件、磁盘预检 | reqwest, tokio, sha1 | `wiremock` 模拟端点 + 失败注入 |
| `qcl-install` | 安装编排：版本文件、资产、natives、Fabric profile 拉取与合并 | qcl-core, qcl-net | 临时目录夹具 + 真实链路（`#[ignore]`） |
| `qcl-runtime` | 游戏进程启动、日志转发、停止、`crash-reports/` 解析 | tokio, qcl-core | 进程夹具 + 纯函数解析单测 |
| `qcl-platform` | 平台探测（系统版本决定 GC 参数） | — | 纯函数单测 |
| `qcl-auth` | 设备码登录、XBL/XSTS 换取、刷新 | reqwest | 纯函数化状态机单测 + 真实端点（`#[ignore]`） |
| `qcl-java` | 本机 JRE 探测（JAVA_HOME / PATH / 常见安装路径 / 注册表）、按需安装 | reqwest, zip | 目录扫描夹具单测 |
| `qcl-mods` | Modrinth 搜索、安装（含依赖补全）、卸载、更新检查、[独立译名库](https://github.com/luoqingciya/Qingci-Mod-Translations)及离线缓存 | reqwest, qcl-net | 纯逻辑单测 + 数据表校验 |
| `qcl-cli` | headless 启动入口，用于 CI 冒烟与问题复现 | clap | 集成测试（Linux + xvfb） |
| `src-tauri` | IPC 命令、事件、窗口 | tauri, 上述 crate | 纯函数与 IPC 契约单测 |

> Linux 通过 Secret Service 管理刷新令牌。单实例、文件定位和凭据存储共用 zbus 6.9 及以上版本。Tauri 插件正式支持该版本后，移除两个固定的 Git 提交和对应的来源许可。

### 3.3 一次启动的数据流

1. 桌面端异步拉取版本清单。启动已选版本时优先读取本地元数据，已合并的 Fabric 版本可直接使用。
2. 缺少原版元数据时按清单下载，通过 SHA-1 校验后将原始 JSON 缓存至 `versions/<id>/<id>.json`，保留 `downloads.client_mappings`。
3. 解析 `libraries`：逐条求值 `rules`（os.name / os.arch / os.version / features）→ 过滤出当前平台所需库。
4. 解压 `classifiers` 中的 natives 到 `versions/<id>/natives/`（排除 `META-INF/`）。
5. 校验 `assets`：按 `assetIndex` 拉取索引 → 并发下载缺失对象到 `assets/objects/<前2位>/<hash>`。
6. 选择 JRE：读 `javaVersion.majorVersion` → 匹配 `runtime/` 下已安装运行时；缺失则安装。
7. 组装命令行：`arguments.jvm` + `arguments.game`，做变量替换（`${classpath}`、`${auth_player_name}`、`${assets_root}`、`${natives_directory}` 等），并求值 `rules` 中的 `features`。
8. 以参数数组形式启动子进程（**禁止字符串拼接**），Windows 使用 `javaw.exe` 避免控制台窗口。
9. 转发 stdout/stderr → `tracing` + 前端控制台事件；解析退出码。
10. 退出后写入本次会话记录（耗时、退出码、崩溃标记）。

### 3.4 IPC 契约（首版）

**命令**：`list_versions`、`get_version_detail`、`create_instance`、`update_instance`、`delete_instance`、`install_version`、`launch_instance`、`kill_instance`、`login_device_code`、`poll_login`、`logout`、`list_accounts`、`get_settings`、`save_settings`、`open_game_dir`

**事件**：`download://progress`（`{task_id, phase, current, total, bytes_per_sec}`）、`launch://state`（`installing | launching | running | exited`）、`log://line`（`{stream, line}`）

约定：所有命令返回 `Result<T, AppError>`，`AppError` 序列化为 `{code, message, detail}`，前端按 `code` 做本地化，不解析英文消息。

### 3.5 下载源与实例目录的配置及 IPC

全局设置 `downloadSource` 保存在 `settings.json`，由 `get_settings` 和 `save_settings` 读写。
缺省或传入 `null` 使用 `auto`，先试原站。显式 `official` 禁用自动切换到 BMCLAPI，
`bmclapi` 优先镜像，无法识别的字符串按 `official` 处理。
有备选源时，首选源响应头最多等待 5 秒。清单类文本从请求到读完正文最多 8 秒，大文件传输不设总时限。换源成功后，同组资源在随后 60 秒内优先使用备选。
分组依据原始 URL 前缀，Forge 和 NeoForge 的构建列表各自独立成组。

| 接口 | 数据与行为 |
|---|---|
| `test_download_sources` | 手动触发，并行向原站和 BMCLAPI 请求版本清单，合计最多等待 8 秒。按原站、镜像顺序返回两项 `{ source, elapsedMs, error }`，成功时 `error` 为 `null`。不换源、不改设置或自动选源状态。 |
| `install-progress` 事件与 `install_game_version` 返回值 | 顶层字段 `source` 记录本次任务累计成功使用过的入口，取 `official`、`bmclapi`、`mixed` 或 `null`。本地命中不计入，入口可能重定向到其他 CDN。`fallback` 为换源原因或 `null`。 |
| `get_settings` 的 `instances[].canDeleteFiles` | 表示是否可选择连文件夹删除。调用 `delete_instance` 时 `deleteFiles` 默认关闭。传 `true` 时后端重新检查目录归属和重叠情况。无 `.qcl-instance` 标记的旧实例只能移除记录。 |

---

## 4. 核心模块设计

### 4.1 版本解析与依赖求值

- `rules` 求值顺序：默认 **deny**，按数组顺序匹配，命中 `allow` 则允许，命中 `deny` 则拒绝；`rules` 为空视为允许。
- `features` 支持集合：`is_demo_user`、`has_custom_resolution`、`has_quick_plays_support`、`is_quick_play_singleplayer`、`is_quick_play_multiplayer`、`is_quick_play_realms`。
- **1.13 之前**的版本使用 `minecraftArguments` 字符串（空格分隔）而非 `arguments` 数组，需双路径支持。
- `os.version` 用正则匹配（如 `^10\.`），仅在声明时求值。
- classpath 去重按 `group:artifact` 保留版本号最高者（loader 场景常见冲突），顺序保持 manifest 顺序（顺序影响类加载）。

### 4.2 下载子系统

| 关注点 | 方案 |
|---|---|
| 并发 | `tokio::sync::Semaphore`，默认 16，可在设置中调 1–32 |
| 校验 | 下载完成后比对 SHA-1；已存在文件先校验再跳过（避免半文件） |
| 重试 | 指数退避，最多 3 次，仅对 5xx / 超时 / 连接错误重试 |
| 断点 | 大文件（client jar、JRE）用 `Range` 续传，小文件直接重下 |
| 进度 | 聚合字节级进度，200 ms 节流上报，避免 IPC 洪泛 |
| 磁盘预检 | 启动前校验剩余空间 ≥ 预估下载量 × 1.2 |
| 原子性 | 先写 `.part` 临时文件，校验通过后 `rename` |
| 镜像 | 自动选择、仅官方或 BMCLAPI 镜像优先，具体行为见第 3.5 节 |

### 4.3 Java 运行时管理

**探测优先级**（用于"使用本机 Java"）：

1. 实例级显式指定的 `java_path`
2. 设置中的全局 `java_path`
3. `JAVA_HOME`
4. `PATH` 中的 `java`
5. 平台常见路径（Windows 注册表 `JDK`/`JRE` 键 + `Program Files\Eclipse Adoptium\*`；macOS `/Library/Java/JavaVirtualMachines/*`；Linux `/usr/lib/jvm/*`）
6. 启动器自管目录 `runtime/<component>/`

**按需安装**：优先使用 Mojang 官方 runtime 清单（`launchermeta.mojang.com/v1/products/java-runtime/.../all.json`），其中按 `component` + 平台给出文件级 SHA-1，可精确复现官方运行时；Mojang 未覆盖的平台/架构回退到 Adoptium API。

**版本匹配规则**：`majorVersion` 精确匹配优先；找不到则向上取最近的更高版本（如 26.3 需 25，本机有 25 则用，只有 21 则提示安装）。**不允许**向下兼容猜测。

### 4.4 认证（微软账号）

采用 **OAuth 2.0 设备码流程**（无需 client secret、无需本地回调端口，最适合桌面应用）：

```
POST https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode
     scope = "XboxLive.signin offline_access"
  → 展示 user_code + verification_uri 给用户

POST .../oauth2/v2.0/token
     grant_type = urn:ietf:params:oauth:grant-type:device_code

POST https://user.auth.xboxlive.com/user/authenticate        (RpsTicket = "d=<ms_access_token>")
POST https://xsts.auth.xboxlive.com/xsts/authorize           (RelyingParty = "rp://api.minecraftservices.com/")
POST https://api.minecraftservices.com/authentication/login_with_xbox
     identityToken = "XBL3.0 x=<uhs>;<xsts_token>"
GET  https://api.minecraftservices.com/minecraft/profile      (Bearer)
```

必须处理的 XSTS 错误码：`2148916233`（无 Xbox 账户）、`2148916235`（地区受限）、`2148916238`（未成年需加入家庭组）。这三个错误在中文用户群中出现频率不低，需要专门的引导文案而非泛化报错。

**令牌策略**：Minecraft `access_token` 有效期 24 h；`refresh_token` 存入 `keyring`，启动时静默刷新；刷新失败才回落到登录界面。任何令牌都不写入日志与配置文件。

### 4.5 启动与进程管理

- 使用 `tokio::process::Command` 以**参数数组**传参，杜绝空格/中文路径导致的引号问题。
- Windows 下指向 `javaw.exe`（无控制台）；stdout/stderr 仍重定向以捕获日志。
- 记录 `Child` 句柄，提供 `kill_instance`；应用退出时询问是否终止游戏进程。
- 退出码映射：`0` 正常；非 0 附最后 50 行 stderr 生成崩溃摘要，引导用户导出日志包。
- 启动器自身崩溃不影响已启动的游戏进程（子进程独立）。

### 4.6 存储布局

沿用官方 `.minecraft` 的目录语义，便于用户迁移与"导入现有游戏目录"：

```
<AppData>/QingciCraftLauncher/
├─ versions/<id>/<id>.json, <id>.jar, natives/
├─ libraries/<group path>/
├─ assets/{indexes,objects,virtual}/
├─ runtime/<component>/<platform>/
├─ instances/<instance-id>/instance.json
├─ logs/
└─ config.json
```

---

## 5. 数据模型（草案）

```rust
pub struct Instance {
    pub id: String,              // uuid v4
    pub name: String,
    pub game_version: String,    // "26.3"
    pub loader: Loader,          // Vanilla | Fabric { version } | Quilt { version } | Forge { version } | NeoForge { version }
    pub java: JavaPreference,    // Auto | Path(PathBuf)
    pub memory_mb: u32,          // 默认 4096
    pub jvm_args: Vec<String>,   // 追加在 manifest 之后
    pub game_args: Vec<String>,
    pub resolution: Option<(u32, u32)>,
    pub created_at: i64,
    pub last_played_at: Option<i64>,
}

pub struct Account {
    pub id: String,              // minecraft uuid
    pub name: String,
    pub kind: AccountKind,       // Microsoft | Offline
    pub skin_model: SkinModel,   // Classic | Slim
}
// 令牌不在此结构中，按 account_id 存 keyring

pub enum LaunchEvent {
    Resolving, Downloading { done: u64, total: u64 }, Installing { step: String },
    Starting, Running { pid: u32 }, Exited { code: Option<i32> }, Failed { code: String },
}
```

离线 UUID 按官方算法生成：`MD5("OfflinePlayer:" + name)` 并置版本位为 3（与官方启动器一致，保证存档与服务器识别一致）。

---

## 6. 目录结构

```
Qingci-Craft-Launcher/
├─ .github/
│  ├─ workflows/{ci.yml, ci-main.yml, release.yml}
│  ├─ ISSUE_TEMPLATE/{bug.yml, feature.yml}
│  ├─ PULL_REQUEST_TEMPLATE.md
│  ├─ CODEOWNERS
│  └─ dependabot.yml
├─ crates/
│  ├─ qcl-core/  qcl-net/  qcl-auth/  qcl-java/  qcl-cli/
├─ src-tauri/          # Tauri 应用（Cargo 包名 qcl-app）
├─ src/                # React 前端
├─ docs/
│  ├─ DEVELOPMENT_PLAN.md   # 本文件
│  └─ adr/                  # 架构决策记录（每个重大选型一篇）
├─ Cargo.toml          # workspace
├─ rust-toolchain.toml # 固定工具链，CI 与本机一致
├─ clippy.toml / rustfmt.toml / deny.toml
├─ package.json / vite.config.ts / tsconfig.json / .oxlintrc.json
├─ CONTRIBUTING.md  SECURITY.md  CHANGELOG.md
└─ LICENSE (GPL-3.0)
```

---

## 7. 里程碑与 PR 拆分

原则：**每个 PR 单一职责、可独立回滚、含测试、CI 全绿后由维护者合并**。下表每个 PR 即一个独立分支。

### Phase 0 · 工程基建（先立规矩，再写代码） ✅ 已完成

| PR | 内容 | 验收标准 |
|---|---|---|
| #1 | `chore: 仓库基建 + workspace 骨架` — README、CONTRIBUTING、SECURITY、PR/Issue 模板、CODEOWNERS、`.gitignore`、`rust-toolchain.toml`、rustfmt/clippy/deny 配置、dependabot，以及根 `Cargo.toml` 与 `qcl-core` 空 crate | 模板生效；`cargo fmt --check` 与 `cargo test` 在本地和 CI 均可执行 |
| #2 | `ci: PR 质量门禁` — fmt / clippy / test 三平台矩阵 / 前端检查 / cargo-deny | 三平台 job 全绿，耗时 < 12 min |
| #3 | `ci: 发布流水线 + Tauri 最小骨架` — hello-world 窗口 + tag 触发三平台打包 | 打 `v0.0.1-alpha` 能产出三平台未签名安装包（draft release） |

> Phase 0 的 PR #3 同时验证"打包链路是否真的三平台可用"。这一步不放后面做，因为签名、WebView 依赖、交叉编译问题一旦在 Phase 4 才暴露，返工成本最高。
>
> PR #1 之所以包含 workspace 骨架：没有可编译的代码，CI 门禁就是空转。骨架只放最小可编译单元，领域模型仍按 PR #4 起逐步落地。

### Phase 1 · 核心库（无 UI，纯 Rust，CI 全覆盖） ✅ 已完成

| PR | 内容 | 验收标准 |
|---|---|---|
| #4 | `feat(core): 领域模型 + manifest 拉取与缓存` | 单测覆盖缓存命中/失效；`insta` 快照固定 26.3 解析结果 |
| #5 | `feat(core): rules 求值 + 库解析 + classpath 组装` | 对 26.3 真实 json 断言库数量与顺序；覆盖 pre-1.13 `minecraftArguments` 分支 |
| #6 | `feat(net): 并发下载器` — 校验/重试/进度/断点 | `wiremock` 注入 500、超时、哈希不匹配三种故障，断言重试与失败语义 |
| #7 | `feat(core): 资产索引 + natives 解压 + 参数模板替换` | 断言 `virtual` 资产映射与 `${}` 变量全部替换完毕（无残留 `${`） |
| #8 | `feat(java): JRE 探测 + Mojang runtime 安装` | 目录夹具覆盖 Win/mac/Linux 布局；版本匹配规则单测 |
| #9 | `feat(cli): headless 启动闭环` | CI 上 `qcl-cli launch 26.3` 下载完成并启动至主菜单（Linux + xvfb），退出码 0 |

### Phase 2 · 桌面 MVP ✅ 已完成

| PR | 内容 | 验收标准 |
|---|---|---|
| #10 | `feat(app): IPC 命令层 + 事件桥` | 前端可收到节流后的进度事件；命令错误结构统一 |
| #11 | `feat(ui): 版本列表 + 下载进度 + 启动按钮` | 三平台手工冒烟：全新环境装包 → 启动 26.3 到主菜单 |
| #12 | `feat(ui): 实例管理 + 设置（内存/JVM 参数/Java 路径）` ✅ | 配置持久化并在重启后生效 |
| #13 | `feat(app): 日志控制台 + 崩溃摘要` | 非 0 退出码能生成可导出的日志包 |

### Phase 3 · 账号 ✅ 已完成

| PR | 内容 | 验收标准 |
|---|---|---|
| #14 | `feat(auth): 设备码登录 + 令牌刷新 + keyring 存储` ✅ | 断网/过期场景下静默刷新成功；令牌不出现于任何日志 |
| #15 | `feat(ui): 登录流程 + 皮肤头像` ✅（头像用首字母色块，未取皮肤贴图） | 正版账号启动后显示正确用户名 |

Mojang 审核通过后一次性落地（#71 客户端 ID 注入 → #73 后端 → #74 界面 → #75 令牌持久化），
随 0.1.3 发布。

### Phase 4 · 模组加载器 🟢 Fabric 与 Forge / NeoForge 均已接入；Quilt 未开始

| PR | 内容 | 验收标准 |
|---|---|---|
| #16 | `feat(loader): Fabric / Quilt`（meta profile 合并到 version.json） | 启动 Fabric 0.20.1 + 26.3 成功 |
| #17 | `feat(loader): Forge / NeoForge`（自研 processor 链 + 库合并） | 至少覆盖一个 LTS 版本；失败时有明确错误码 |
| #18 | `feat(mods): Modrinth 搜索与安装` | 依赖解析不破坏现有实例（安装前快照） |

Fabric 的界面（选版本 → 选加载器 → 安装 → 启动）已在后续 PR 中接入；#18 也已落地，
并额外做了卸载、更新检查、依赖补全与中文译名库。Forge / NeoForge 已按自研 processor
链接入（见下节「最终实现」），Quilt 仍未开始。

#### Forge / NeoForge 可行性调研（2026-10-27，当时的结论）

结论：**技术上可行，且不必自己重写 processors**——但国内网络下有三个必须处理的坑。
（当时的判断是「调官方安装器」；最终实现改成了自研执行链，见本节末尾。）

现代 Forge 安装器的命令行契约（**已用真实 installer 实测**，`1.20.1-47.2.0`，
经 BMCLAPI 下载，`java -jar forge-installer.jar --help` 输出）：

```
--installClient [File]  Install the client files to the specified directory (default: .)
--installServer [File]  Install a server to the specified directory (default: .)
--mirror <URL>          Use a specific mirror URL
--offline               Don't attempt any network calls
--debug                 不删除任何文件
-h, --help
```

源码（`MinecraftForge/Installer` 分支 2.0，`SimpleInstaller.java`）里
`--installClient` 会显式 `headless = true`，不需要界面。

`ClientInstall.run()` 自己会做完这些：解出 Forge 的 version json → 下 vanilla client jar →
下 libraries → **跑 processors**。最后一步正是自己实现时最贵的地方。

三个坑：

1. **目标目录必须有 `launcher_profiles.json`**（或 `launcher_profiles_microsoft_store.json`），
   否则直接报「你还没有运行过启动器」。我们的游戏目录没有这个文件，要写一个 stub。
2. **MC 本体永远从 `launchermeta.mojang.com` 取**，`--mirror` 管不到
   （`DownloadUtils.MANIFEST_URL` 是硬编码的）。这与「BMCLAPI 提供不了 MC 本体」是同一件事。
3. **安装前会探测若干 Mojang/Forge 主机并校验证书**，任一失败即中止
   （"Failed to validate certificates"）。国内 `launchermeta` 不可达时**即使给了 `--mirror`
   也会直接退出**。绕法是 `--offline`，但那要求先用我们自己的下载器（含镜像兜底）
   把 vanilla jar 与 libraries 备齐。

#### BMCLAPI 对 Forge / NeoForge 是**真镜像**（实测）

这一点与 MC 本体相反，实现时要区别对待：

| 目标 | 镜像行为 | 实测 |
|---|---|---|
| Forge maven 产物 | **真镜像** | pom 取回内容与官方 SHA-1 完全一致；installer jar 5.7 MB，2.4 MB/s |
| NeoForge maven 产物 | **真镜像** | 返回 SHA-1 寻址的下载地址，说明有货 |
| MC 客户端 jar（`/v1/objects`） | **回源官方** | 5/5 落到 `piston-data.mojang.com`，不是镜像 |
| MC 元数据（`/v1/packages`） | 自家 CDN | 5/5 落到 `bmclapi*.sakura.*`，本机不通 |

BMCLAPI 有多个后端，路由随机：Forge maven 稳定落到 `mirrors.cernet.edu.cn` /
`unicom.mirrors.ustc.edu.cn`（可用），MC 元数据稳定落到 `bmclapi*.sakura.*`（本机不通）。
所以「镜像能不能用」要**按产物类型分别看**，不能一句话概括。

一个直接对比：官方 `maven.minecraftforge.net` 本机约 500 B/s，经 BMCLAPI 是 2.4 MB/s。

未完成：`--installClient` 的完整流程（要准备 `launcher_profiles.json` 与 vanilla jar）。
CLI 契约与下载链路已实测，安装流程本身还没跑过。

#### 最终实现（2026-10-29）：自研 processor 执行链

上面的三个坑全部来自**官方安装器**这个中间层。`install_profile.json` 已经把每一步的参数
写清楚了，所以最终没有走安装器，而是自己编排：

| 步骤 | 谁来跑 |
|---|---|
| `MCP_DATA` / `MERGE_MAPPING` / `jarsplitter` / `AutoRenamingTool` / `binarypatcher` | 原样跑官方 processor（`java -cp … Main-Class …`），**不重写实现** |
| `DOWNLOAD_MOJMAPS` | 换成本项目下载器：地址取自本地 `versions/<mc>/<mc>.json` 的 `downloads.client_mappings`，可走镜像、校验 SHA-1 |
| `EXTRACT_FILES` / `BUNDLER_EXTRACT` | `sides` 里没有 client，客户端跳过 |

于是那三个坑自然消失：不需要 `launcher_profiles.json`、不需要从 `launchermeta` 取 MC 本体、
不需要为证书探测配代理。`--offline` 也不再需要——它本来也关不掉 processor 的网络
（processor 是独立 JVM，`DOWNLOAD_MOJMAPS` 把 `launchermeta` 写死且先删输出再下载）。

产物与官方安装器**逐字节一致**：Forge 1.20.1-47.2.0 的 `MC_SLIM` / `MC_EXTRA` / `PATCHED`
三个 SHA-1 与 profile 声明值完全相同。

1.12.2 及更早的 profile 没有 `processors`（只有一个 `install` 段，由安装器把内嵌 jar 复制成
`versions/<id>/<id>.jar`），那部分仍走官方安装器，按 `has_processors` 自动分流。

实现见 `crates/qcl-install/src/forge_processor.rs`。

**启动验证（2026-10-29 已完成，Forge 1.20.1）**：装齐 94 个版本文件与 3575 个资产
（651 MB）后启动，游戏日志里出现 `Forge mod loading, version 47.2.0, for MC 1.20.1`
与 `Setting user` / `Sound engine started`，即进入主菜单。过程中修掉两个真实缺陷：

1. **`inheritsFrom` 没合并**：安装器写出的 JSON 只有 29 个库、没有 `assetIndex`、
   没有 `downloads`，游戏参数里也没有 `--username`。不合并直接启动必然失败，
   现由 `crates/qcl-install/src/inherit.rs` 处理（父在前、子追加）。
2. **缺 `${library_directory}` / `${classpath_separator}` 变量**：Forge 的模块路径
   靠这两个变量拼，原版 JSON 里不出现，命令组装直接报 `UnknownVariable`。

另外记一笔：**MC 1.20.1 跑不了 Java 26**（`Unsupported class file major version 70`，
ASM 9.5 只支持到 Java 21），验证时用的是 JRE 17。

**1.16.5 交叉验证（同日补做）**：同一套链在 Forge 1.16.5-36.2.39 上又挂了四次，
暴露的都是跨版本兼容性缺陷，且**前两条连原版都受影响**：

| 缺陷 | 后果 |
| --- | --- |
| 规则动作只认 `allow` / `deny` | 1.16.5 的 `version.json` 用 `disallow`，整份 JSON 解析失败 |
| 规则求值取「第一条命中」 | 官方是后面的推翻前面的，否则 `[allow, disallow@osx]` 里的排除永远不生效 |
| `url: ""` 的构件仍排进下载计划 | 拿空地址建请求，`builder error` |
| 没解安装器内嵌的 `maven/` 树 | 缺 `forge-<v>.jar`，启动报 `Cannot find launch target` |

还有一处合并语义：库要按 `group:artifact` **替换**而不是并存——Forge 1.16.5 用
log4j 2.15.0 顶掉原版的 2.8.1，两份都留在 classpath 上时旧版先命中，`%tEx` 抛
`NoSuchMethodError`。修完后 1.16.5 与 1.20.1 都能进主菜单。

**NeoForge 21.1.72 同样实测通过**（Java 21，133 个库、3888 个资产 / 826 MB）：
日志里有 `ModLauncher running`、mod 发现列出 `neoforge-21.1.72-universal.jar` 与
`client-1.21.1-20240808.144430-srg.jar`、纹理图集创建完成，进入主菜单。

### Phase 5 · 发布工程 🟡 在线更新已完成，其余未开始

已完成：`tauri-plugin-updater` 自动更新（签名校验 + 静默安装 + 重启）、GitHub Release 分发、
Windows 便携版产物、三平台更新（0.1.15 起）。COS 分发已于 2026-11-10 关闭并移除。

未完成：Windows Authenticode 签名、macOS codesign + 公证、i18n（zh-CN / en-US）、`v1.0.0`。

**版本号策略**：MVP 前保持 `0.x.y`，Phase 5 完成后发布 `1.0.0`；此后 SemVer + `CHANGELOG.md` 由 `git-cliff` 从 Conventional Commits 生成。

---

## 8. CI/CD 设计

### 8.1 PR 门禁（`.github/workflows/ci.yml`）

触发：**只有 `pull_request`**（含 draft 转 ready）与手动 `workflow_dispatch`。

合并到 `main` 之后由 `.github/workflows/ci-main.yml` 跑一个子集（`fmt` / `clippy` /
`test (ubuntu)` / `frontend` / `deny`）。两套分开的理由：分支保护开了 strict，
合并出来的树与 PR head 完全一致，全套再跑一遍是重复的；而三平台构建在 CI 里没有
下游消费者，发版由 `release.yml` 自己构建。`ci-main.yml` 留着是为了给 main 一个状态
（README 徽章指向它），以及万一有人绕过 PR 直接推 main 时能立刻发现。

| Job | 运行环境 | 内容 |
|---|---|---|
| `fmt` | ubuntu-latest | `cargo fmt --all --check`（最快失败，先跑） |
| `clippy` | ubuntu-latest | `cargo clippy --workspace --all-targets -- -D warnings` |
| `test` | **matrix: ubuntu / windows / macos** | `cargo test --workspace --all-features` |
| `coverage` | ubuntu-latest | `cargo llvm-cov` + 上传 Codecov（不阻断合并，只看趋势） |
| `frontend` | ubuntu-latest | `pnpm install --frozen-lockfile` → `oxlint` → `vitest run` → `tsc --noEmit` → `vite build` |
| `deny` | ubuntu-latest | `cargo deny check`（许可证白名单 + 已知漏洞 + 重复依赖） |
| `build` | **matrix: 三平台** | `pnpm tauri build --no-bundle`（PR 只编译不打包） |

> 前端 lint 用 **oxlint** 而非 eslint：`typescript-eslint` 的 peer 依赖是
> `typescript <6.1.0`，与本项目使用的 TS 7 不兼容。oxlint 自带 TS 解析，不依赖 `typescript` 包。

**缓存**：`Swatinem/rust-cache@v2`（按 `Cargo.lock` 哈希 + target 分键）、pnpm store、
apt 的 `.deb` 与软件源索引（自定义 composite action，见 `.github/actions/linux-deps/`）。

**实测耗时**（run 40213422671）：`build` 三平台 223 / 194 / 179 秒，`test` 137 / 118 / 69 秒，
`coverage` 108 秒，`clippy` 76 秒。Linux 的依赖安装步骤约 50 秒——那是解包 196 个包的固定成本，
缓存只消除下载（实测 apt 下载行数 196 → 0），不减少解包时间。

**`build` job 按路径过滤**：纯文档或纯 CI 改动会跳过三平台编译（实测 596 秒 → 38 秒），
但 job 本身仍报 `success`，避免卡住必需的状态检查。

**Linux 构建前置依赖**（易漏，必须写进 workflow）：`libwebkit2gtk-4.1-dev`、`libappindicator3-dev`、`librsvg2-dev`、`patchelf`、`libssl-dev`。

**`build` job 的存在理由**：本机通过、CI 失败是跨平台项目最常见的坑（Windows 路径大小写、macOS SDK 差异、Linux WebKit 版本）。把编译放进 PR 门禁，问题在合并前暴露。

### 8.2 发布流水线（`.github/workflows/release.yml`）

触发：推送 `v*` tag（或 `workflow_dispatch`，默认 dry run）。

```
tag v0.1.4
  └─ publish (windows-latest)
       ├─ 校验 tag / package.json / tauri.conf.json / Cargo.toml 四处版本一致
       ├─ pnpm tauri build --bundles nsis --config tauri.release.json
       │    （createUpdaterArtifacts 只在这份 release 配置里打开，
       │      贡献者本地打包不需要签名密钥）
       ├─ 生成 latest.json（版本、说明、安装包 URL、.sig 原文）
       └─ 创建 GitHub Release（三平台安装包 + .sig + latest.json）
```

**为什么分发走 GitHub Releases**：COS 需要单独的桶、域名与匿名读配置，而它只承载三个小文件；
GitHub Release 本来就要创建（人工下载与版本说明），直接复用。代价是直连 GitHub 不可靠的网络下
更新会失败——签名校验与下载走同一条通道，没有别的兜底（COS 已于 2026-11-10 关闭）。

**签名与密钥管理**（全部走 GitHub Secrets，禁止入库）：

| Secret | 用途 |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | 自动更新签名（必填）。私钥丢失等于再也发不出能被现有客户端接受的更新 |

macOS 的 codesign + 公证、Windows 的 Authenticode 目前都**没有**——前者需要付费开发者账号，
后者需要代码签名证书。两者都不影响更新通道的完整性（那是 minisign 签名负责的），
只影响系统对程序来源的信任提示。

**发布产物覆盖三个平台，唯一的通道是 GitHub Release。**
0.1.15 起清单覆盖四条目标（`windows-x86_64`、`linux-x86_64`、`darwin-aarch64`、
`darwin-x86_64`），下载地址全部指向 GitHub Release。0.1.14 及更早的客户端只读
已关闭的 COS，收不到这些更新——受影响用户需手动下载一次。

macOS 的更新包是 `.app.tar.gz`，用 tar+gz 解压，**不依赖**因 RUSTSEC-2026-0367/0368
关掉的 `zip` 特性（曾误判依赖，查过 tauri-plugin-updater 2.14.0 源码后更正）。
Apple 签名/公证仍缺（需要付费开发者账号），minisign 签名照常。

### 8.3 分支保护（main）

- 禁止直接 push（含管理员）
- 必须通过 PR，且 **至少 1 个 review approval**
- 必须通过 required checks：`fmt`、`clippy`、`test (ubuntu/windows/macos)`、`frontend`、`deny`
- 必须为最新分支状态（`Require branches to be up to date`）
- 使用 **Squash merge**，启用 `Require linear history`
- 合并后自动删除分支
- 禁止 force push、禁止删除 main

---

## 9. 分支与协作规范

### 9.1 分支模型：Trunk-Based

- `main` 始终可发布，短生命周期分支，生命周期目标 ≤ 3 天。
- 命名：`feat/<scope>-<desc>`、`fix/<scope>-<desc>`、`chore/...`、`docs/...`、`ci/...`、`refactor/...`
- 紧急修复同样走 PR（`fix/hotfix-...`），仅在服务不可用等极端场景才允许直推并立即补 PR 说明。

### 9.2 PR 规则（硬性）

1. **一 PR 一事**。混合重构与功能变更的 PR 直接打回。
2. **有效 diff ≤ 400 行**（不含测试、生成代码、锁文件）。超限须拆分为堆叠 PR（stacked PR），并在描述中标注依赖顺序。
3. **必须包含测试**：新增逻辑要有单测；修 bug 要有能复现的回归测试。
4. **必须更新文档**：涉及架构或契约变更，同步 `docs/`；重大决策补一篇 ADR。
5. **禁止提交**：注释掉的代码、`dbg!`/`println!` 调试输出、密钥与本地路径、未使用的依赖。
6. **提交信息**遵循 Conventional Commits；PR 标题即最终 squash 提交信息。
7. **CI 全绿 + 自审 checklist 完成**后才请求 review。

### 9.3 PR 模板要素

变更说明（做什么/为什么）｜关联 Issue｜测试方式（如何验证）｜风险与回滚方案｜截图或日志（UI 变更必填）

---

## 10. 质量门禁

| 门禁 | 工具 | 阈值 |
|---|---|---|
| 格式 | `cargo fmt` | 零差异 |
| 静态检查 | `cargo clippy -D warnings` | 零告警 |
| 单测 | `cargo test` | 全绿；`qcl-core` / `qcl-net` 行覆盖 ≥ 70% |
| 前端类型 | `tsc --noEmit` | 零错误 |
| 依赖合规 | `cargo deny` | 许可证白名单；无已知 RUSTSEC 漏洞 |
| 依赖更新 | Dependabot | 每周分组 PR，CI 全绿自动合并（patch 级） |
| 发布体积 | CI 断言 | 超预算则 Release job 失败 |

**覆盖率的现实定位**：只对纯逻辑 crate 设阈值。`src-tauri` 与 UI 不做覆盖率要求，改为 E2E 冒烟 + 手工验收清单。

---

## 11. 性能与体积预算

| 项 | 预算 | 手段 |
|---|---|---|
| Release profile | `opt-level = "s"`、`lto = "fat"`、`codegen-units = 1`、`strip = true` | 体积优先；`panic = "abort"` 需先确认插件不依赖 `catch_unwind`，验证后再开 |
| 前端产物 | 首屏 JS ≤ 150 KB gzip | React 19 + 路由级 `lazy()` 代码分割 + 按需引入图标 |
| 启动路径 | 冷启动不阻塞 UI：manifest 请求异步化，先渲染本地缓存 | 首屏读缓存 → 后台刷新 |
| 下载吞吐 | 16 并发；单文件大流量走 Range | 避免小文件挤占连接池 |
| 事件频率 | 进度事件 200 ms 节流 | 防止 IPC 洪泛拖垮 WebView |

---

## 12. 风险登记

| # | 风险 | 影响 | 对策 |
|---|---|---|---|
| R1 | Mojang 接口变更（如版本号方案改 `26.x`） | 启动失败 | 完全 manifest 驱动；接口层加 `insta` 快照，变更即报警 |
| R2 | Windows 未签名 exe 被 Defender/SmartScreen 拦截 | 用户流失 | 尽早接入代码签名（SignPath 开源免费额度 / Azure Trusted Signing） |
| R3 | macOS 公证需要付费开发者账号 | 无法分发 | Phase 0 即确认账号状态；未就绪则先发未签名 dmg 并在 README 说明 `xattr` 处理 |
| R4 | WebView2 在旧版 Win10 缺失 | 启动白屏 | 使用 Tauri 的 `downloadBootstrapper` 安装模式 |
| R5 | Forge/NeoForge 安装流程复杂 | 工期不可控 | **已解除**：改为自研 processor 执行链（不再依赖官方安装器），产物 SHA-1 与上游声明一致；≤1.12.2 仍走安装器 |
| R6 | 微软 OAuth 需要注册 Azure 应用（client_id） | 阻塞登录 | 立即注册（`consumers` 租户、允许公共客户端流、无需 secret） |
| R7 | 中文/空格路径导致 JVM 参数解析失败 | 区域性高频问题 | 全程参数数组传参；CI 增加含空格与中文的路径用例 |
| R8 | 首次下载 500 MB 体验差 | 留存 | 分阶段进度 + 可中断续传 + 复用已有 `.minecraft` 资源（去重校验） |
| R9 | GPL-3.0 传染性影响未来商业化 | 法律 | 立项即明确：保持 GPL-3.0；若未来需闭源，须在贡献者协议层面提前规划 |

---

## 13. 下一步

Phase 0–3 已完成（含正版登录与实例管理），Fabric 与模组管理已接入，在线更新与两条分发通道已上线。

0.1.6 做了一轮界面打磨（对照外部评审逐条核对）：启动页补上游戏目录与已装模组数、日志按级别筛选/搜索/复制、
模组标出已装与依赖与「不适配当前版本」、设置页分组、关于页运行环境一键复制、深浅主题文字对比度修到 AA。
这些属于体验债，不改变下面的优先级。

接下来按优先级：

1. **Forge / NeoForge 收尾**（Phase 4 剩余项，R5 已解除）：自研 processor 链已落地，
   产物与官方安装器逐字节一致；Forge 1.16.5 / 1.20.1 与 NeoForge 21.1.72 均已实测进入
   主菜单。剩余是 Quilt，以及 ≤1.12.2 那条官方安装器路径的实测。
2. **macOS 签名与公证**（R3）：未签名的通用 dmg 已经在 0.1.8 发布，用户需右键打开；
   要消掉这个门槛得买 Apple 开发者账号。updater 的 `zip` 特性也要先恢复才谈得上自动更新。
3. **代码签名**（R2）：Windows Authenticode / macOS 公证，缓解 SmartScreen 拦截。
4. **i18n**（Phase 5）：zh-CN / en-US。

---

## 附：决策记录索引

| ADR | 主题 | 状态 |
|---|---|---|
| ADR-0001 | 选择 Tauri 2 而非 Electron | [已撰写](adr/0001-tauri-over-electron.md) |
| ADR-0002 | 前端选用 React 19 | [已撰写](adr/0002-react-19.md) |
| ADR-0003 | 配置用 JSON 而非 SQLite | [已撰写](adr/0003-json-config.md) |
| ADR-0004 | 认证采用设备码流程 | [已撰写](adr/0004-device-code-flow.md) |
| ADR-0005 | 加载器安装走自研 processor 链 | [已撰写](adr/0005-loader-install-pipeline.md) |
