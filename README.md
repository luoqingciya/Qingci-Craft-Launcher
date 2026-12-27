<p align="center">
  <img src="assets/branding/app-icon.png" width="120" alt="Qingci Craft Launcher">
</p>

# Qingci Craft Launcher（清辞）

**中文** | [English](README.en.md)

[![CI](https://github.com/luoqingciya/Qingci-Craft-Launcher/actions/workflows/ci-main.yml/badge.svg)](https://github.com/luoqingciya/Qingci-Craft-Launcher/actions/workflows/ci-main.yml)
[![License: GPL-3.0](https://img.shields.io/badge/license-GPL--3.0-blue.svg)](LICENSE)

用 **Tauri 2 + Rust** 构建的跨平台、轻量级 Minecraft Java 版启动器。

> 当前进度：**能装、能启、能管模组、能自动更新**。
> 原版（26.3，以及 1.7.10 这类含 legacy 资产布局的旧版本）的完整链路已跑通：
> 拉清单 → 下载约 598 MB → 选 Java → 组装命令 → 启动 → 实时日志 → 优雅停止。
> 可选择 Fabric / Forge / NeoForge 加载器。
> 模组页支持搜索、安装（自动补必需依赖）、卸载与更新检查，
> 已装的项目直接标出，装前能看到会带上哪些依赖，检查更新时同时报出不适配当前版本的模组。
> 日志区可按级别筛选、搜索、复制。
> 异常退出会给崩溃摘要，并读取游戏自己写的 `crash-reports/`。
> 安装版支持在线更新：查到新版本后下载、校验签名、静默安装并重启。
> 路线图见 [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md)，变更见 [CHANGELOG.md](CHANGELOG.md)。

## 功能现状

| 能力 | 状态 | 说明 |
|---|---|---|
| 版本清单 | ✅ | 根据 Mojang 的 `version_manifest_v2.json` 列出可用版本 |
| 安装与校验 | ✅ | 按清单中的 SHA-1 校验游戏客户端、依赖库、资产和 natives |
| Java 选择 | ✅ | 按版本要求自动挑选；也可手动指定，低于要求会直接拒绝 |
| 启动与日志 | ✅ | 实时转发 stdout/stderr，「停止」能真正终止进程 |
| 设置 | ✅ | 游戏目录、离线玩家名、最大内存、Java 运行时、下载源 |
| 模组加载器 | ✅ | 可选 Fabric、Forge 或 NeoForge。已验证 Forge 1.16.5、1.20.1 与 NeoForge 21.1.72 都能进主菜单 |
| 模组管理 | ✅ | Modrinth 搜索 / 安装 / 卸载 / 更新检查；安装时自动补必需依赖，装前可预览依赖 |
| 模组状态 | ✅ | 已装的项目直接标出；检查更新时同时报出不适配当前版本的模组 |
| 中文译名与筛选 | ✅ | [独立译名库](https://github.com/luoqingciya/Qingci-Mod-Translations)、离线基础词条、中文搜索别名和 19 个中文分类 |
| 日志工具 | ✅ | 按级别筛选、关键词搜索、一键复制（复制的是筛选后的行） |
| 崩溃摘要 | ✅ | 非 0 退出时给出结论，并读取 `crash-reports/` 里的报告 |
| 在线更新 | ✅ | 安装版自动检查，签名校验通过才安装 |
| 微软正版登录 | ✅ | 设备码流程（启动器碰不到密码）；令牌存系统凭据库，启动时静默刷新 |
| 实例管理 | ✅ | 多份独立游戏目录，各自的版本选择互不干扰；启动页可直接打开目录、看到已装模组数 |
| 运行环境 | ✅ | 关于页显示版本 / 系统架构 / Tauri / WebView，一键复制成反馈文本 |

## 设计取向

- **轻量**：复用系统 WebView。便携版可执行文件 12.7 MB，NSIS 安装包 3.8 MB。
- **跨平台**：Windows 10+ / macOS 12+ / Linux（glibc 2.31+），三平台 CI 构建与测试。发布产物覆盖 Windows、macOS 与 Linux。
- **可验证**：核心逻辑（版本解析、依赖求值、参数组装、认证协议、模组解析、崩溃报告解析）放在不依赖 GUI 的 Rust crate 中，CI 里 380 个 Rust 测试 + 184 个前端测试全量覆盖。
- **清单驱动**：版本、依赖库、JVM 参数全部从官方清单推导，不硬编码任何版本列表。

## 技术栈

| 层 | 选型 |
|---|---|
| 应用框架 | Tauri 2.12（Rust 1.99.1 / edition 2024，MSRV 1.90） |
| 前端 | React 19 + TypeScript 7 + Vite 8 + Tailwind CSS 4 |
| 异步与网络 | tokio + reqwest（rustls） |
| 前端质量 | vitest + Testing Library；oxlint（不用 eslint，见下） |
| 更新分发 | `tauri-plugin-updater` + 腾讯云 COS（签名校验，见 [docs/RELEASE.md](docs/RELEASE.md)） |
| 凭据存储 | 系统凭据库：Windows Credential Manager / macOS Keychain / Secret Service（见 [SECURITY.md](SECURITY.md)） |

> **为什么 lint 用 oxlint**：`typescript-eslint` 的 peer 依赖是 `typescript <6.1.0`，
> 而本项目用 TS 7（Go 原生编译器）。oxlint 自带 TS 解析、不依赖 `typescript` 包。

## 仓库结构

```
crates/          Rust 领域层（全部可在无 GUI 环境测试）
  qcl-core       版本解析、规则求值、启动命令组装（纯逻辑，无 IO）
  qcl-net        下载计划、执行器、HTTP 下载与 SHA-1 校验
  qcl-install    安装编排：版本文件、资产、natives、Fabric profile 合并、
                 Forge / NeoForge 的 processor 链与 `inheritsFrom` 合并
  qcl-java       Java 探测与按需安装
  qcl-runtime    游戏进程启动、日志转发、停止，以及 crash-reports 解析
  qcl-platform   本机平台探测（系统版本决定 GC 参数）
  qcl-auth       微软设备码登录与 Xbox 认证链（协议层，不落盘令牌）
  qcl-mods       Modrinth 搜索/安装/卸载/更新检查、依赖补全、中文译名库
  qcl-cli        无界面入口（冒烟与排查用）
src-tauri/       Tauri 应用层（薄适配，只做 IPC 与状态持有）
src/             React 19 前端
docs/            开发规划、发版说明与架构决策记录
assets/          品牌资产（应用图标源文件）
```

## 安装

从 [Releases](https://github.com/luoqingciya/Qingci-Craft-Launcher/releases) 下载：

| 平台 | 文件 | 大小 | 说明 |
|---|---|---|---|
| Windows | `QingciCraftLauncher_*_x64-setup.exe` | 3.8 MB | NSIS 安装程序，装到用户目录，不需要管理员权限；支持自动更新 |
| Windows | `QingciCraftLauncher_*_x64-portable.exe` | 12.7 MB | 免安装，双击即用；游戏目录在 exe 旁边；**不支持自动更新** |
| macOS | `QingciCraftLauncher_*_universal.dmg` | 12.1 MB | 通用二进制，Intel 与 Apple Silicon 都能跑；**未签名**，首次打开需要右键「打开」 |
| Linux | `QingciCraftLauncher_*_amd64.deb` | 5.3 MB | Debian / Ubuntu 安装包，依赖系统已有的 webkit2gtk |
| Linux | `QingciCraftLauncher_*_x86_64.AppImage` | 83.5 MB | 免安装，自包含运行时 |

macOS、Linux 产物与 Windows 便携版**只在 GitHub Releases 提供**，不走自动更新
（更新服务器上只放 Windows 安装包）。

### macOS 首次打开

dmg 里的应用**没有签名，也没有经过公证**——这需要付费的 Apple 开发者账号。
macOS 会因此拒绝直接双击运行，提示「无法验证开发者」。三种打开方式任选：

1. **右键点应用 → 打开**，在弹出的对话框里再点「打开」（只需一次）
2. 系统设置 → 隐私与安全性 → 底部会有一条拦截记录 → 「仍要打开」
3. 终端执行 `xattr -dr com.apple.quarantine "/Applications/Qingci Craft Launcher.app"`

第 3 种最省事，也最不直观——**没有别的办法**，除非买开发者账号做签名与公证。
这是未签名分发的固有代价，不是这一版的问题。

安装位置没有限制，但**不要放在只读位置**：游戏目录默认跟着应用走，不可写时会回退到
`~/Library/Application Support/cn.luoqingciya.qcl/`（界面会提示原因）。

三个平台体积差这么多，是因为**复用系统 WebView 的程度不同**：Windows 用系统自带的 WebView2，
deb 依赖发行版仓库里的 `libwebkit2gtk-4.1`，而 AppImage 必须自带一整套 WebKitGTK +
JavaScriptCore + GTK3 才能在任意发行版上直接跑——那套东西本身就占 70 MB 以上。
只要体积就选 deb，要「下载就能双击运行」就选 AppImage。

体积取当前版本的实测值，版本之间会有小幅浮动。

### 下载源怎么选

不确定时，在「设置 → 下载」保留默认的**自动选择**。镜像是下载同一份游戏文件的另一个入口。
[BMCLAPI](https://bmclapidoc.bangbang93.com/) 由第三方提供，适用于部分游戏文件和加载器。
微软登录、Modrinth 和启动器更新各自使用独立的服务。

| 下载源 | 适合什么情况 | 请求顺序 |
|---|---|---|
| 自动选择（默认） | 日常使用 | 先试原站，失败后尝试 BMCLAPI |
| 仅官方 | 希望避免自动使用第三方镜像 | 使用原始地址，失败时不主动切换到 BMCLAPI |
| BMCLAPI 镜像优先 | 原站经常超时 | 有镜像时先试 BMCLAPI，失败后尝试原站 |

有备选源时，启动器最多等 5 秒让首选源返回响应头。清单类文本在首选源的总时限为 8 秒，大文件下载不受这个总时限限制。
超时、请求失败或内容校验失败时会尝试另一个入口。
换源成功后，接下来 60 秒内会优先从新来源下载同类文件。
进度条显示本次任务成功使用过的入口，最终提供文件的 CDN 可能不同。保存新设置后，已开始的下载继续沿用原策略。

「测试下载源」会同时读取原站和 BMCLAPI 的版本清单，即使选了「仅官方」也会访问两站。
测试最多等 8 秒，不会改动设置。清单响应快也不保证大文件下载快。
有关文件校验和来源的限制，见[安全策略](SECURITY.md)。

### 游戏目录与实例

默认游戏目录是**安装目录下的 `game/`**（便携布局：整个目录拷走就能迁移）。
若安装位置不可写，会自动回退到应用数据目录并在界面提示原因。

每个实例有独立的游戏目录和版本选择。新建实例默认放在 `instances/<名字>`，
目录已存在时会另取名称。在设置页可以重命名、移除实例，也可以选择与其他实例互不重叠的目录。

**「仅移除」保留存档和模组**。只有启动器创建、带有 `.qcl-instance` 标记且通过目录检查的独立实例，
才能选「连文件夹删除」。没有标记的旧实例只能从列表移除。

**安装版与便携版的设置互不影响**：安装版存在 `%APPDATA%\cn.luoqingciya.qcl\`，
便携版存在 exe 旁边（`settings.json`）。两者用的是同一个应用标识符，早期共用一份配置，
结果一边选的版本会出现在另一边——现在分开了。

**同一时间只开一个启动器窗口**：再双击会聚焦已有窗口，而不是开出第二个。注意安装版与便携版
共用应用标识符，所以两者之间也是互斥的——已经开着安装版时再双击便携版，会跳到安装版的窗口。

### 在线更新

**仅 Windows 安装版支持**。启动后会自动检查更新（查不到就什么也不提示）。查到新版本时
「关于」页会给出提示与更新说明，点「下载并安装」后：

1. 从 COS 下载安装包
2. **用内置公钥校验 minisign 签名**，对不上就拒绝安装
3. 静默安装并自动重启

不支持的两种情况，界面都会直接引导到下载页，而不是给一个点了就报错的按钮：

- **便携版**：没有卸载器，Windows 不允许替换正在运行的 exe
- **Linux**：安装包（AppImage / deb）不上 COS，只在 GitHub Releases 提供

配置与密钥管理见 [docs/RELEASE.md](docs/RELEASE.md)。

## 模组加载器

选好游戏版本后，可以在同一个对话框里选加载器：**Fabric / Forge / NeoForge**（Quilt 尚未支持）。
可选的加载器版本从上游清单实时拉取，不硬编码。

- **Fabric** 只需合并一份 profile，安装是秒级的。
- **Forge / NeoForge** 安装时会下载依赖，按需要获取 Mojang mappings，并在本机处理原版 JAR。
  这些下载遵循上面的下载源设置。旧版 Forge（通常为 1.12.2 及更早）由官方安装器处理，它有独立的网络请求。
- 设置里手动指定的 Java 同时用于安装 Forge / NeoForge 和启动游戏。路径失效或版本过低时会提示更换。
  自动选择时优先匹配游戏要求，安装器最低可用 Java 8，启动游戏仍须满足该版本的 Java 要求。
- 每个「游戏版本 + 加载器版本」组合有独立的版本目录，换加载器版本不会覆盖已有的安装。

> 加载器能装上不等于游戏能跑：Forge / NeoForge 对 Java 版本比原版更敏感。
> 例如 1.20.1 的 Forge 跑不了 Java 26（ASM 版本不够），需要用该版本对应的 Java。

### 模组更新和崩溃排查

「模组 → 已安装 → 检查更新」会分别标出有新版本、不适配和检查失败的文件。手动放进
`mods/` 且没有来源记录的文件会单独提示。安装时会复用通过校验的兼容依赖。
如果已装依赖不在兼容列表里，请先检查该依赖的更新，以免两个版本同时加载。

安装器会先处理依赖，再替换主模组。若后续步骤失败，已经装好的依赖仍会保留。
同名的手动文件内容不一致时，启动器会保留原文件并提示冲突。

启动页的日志保留最近几次运行的输出，按实例和启动时间顺序分段。崩溃摘要只使用本次运行的日志和新报告。

## 本地开发

前置要求：

- Rust **1.99.1**（由 `rust-toolchain.toml` 固定，`rustup` 会自动安装）
- Node.js ≥ 22 与 pnpm ≥ 10
- Windows 需 MSVC Build Tools；Linux 需 `libwebkit2gtk-4.1-dev` 等依赖（见 CI 配置）

常用命令：

```bash
# Rust 侧
cargo fmt --all --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --all-features

# 前端（lint + 单元测试 + 类型检查 + 生产构建）
pnpm install
pnpm lint
pnpm test
pnpm build

# 桌面应用（开发模式：热重载）
pnpm tauri dev

# 打包（产出安装程序）
pnpm tauri build              # 同时产出 NSIS 与 MSI
pnpm tauri build --bundles nsis

# 无界面入口：安装并打印启动命令，不启动游戏
cargo run -p qcl-cli -- 26.3 --dry-run
```

## 参与贡献

本项目严格采用 PR 流程：任何改动（含文档）都必须经分支 → PR → CI 全绿 → 评审通过 → Squash 合并。
详见 [CONTRIBUTING.md](CONTRIBUTING.md)（[English](CONTRIBUTING.en.md)）。

发版与在线更新的配置、密钥管理与排错见 [docs/RELEASE.md](docs/RELEASE.md)（[English](docs/RELEASE.en.md)）。

## 免责声明

本项目为非官方启动器，与 Mojang Studios、Microsoft 无任何隶属关系。
"Minecraft" 是 Mojang Studios 的商标。本项目不分发任何游戏本体、库文件或资源文件，启动器按下载源设置在运行时获取所需文件。
本项目不提供、也不会提供任何绕过正版验证的功能。

## 许可证

[GPL-3.0](LICENSE)，并附有 **GPLv3 第 7 条附加条款**（[ADDITIONAL-TERMS.md](ADDITIONAL-TERMS.md) · [English](ADDITIONAL-TERMS.en.md)）：

- 分发时须保留版权与许可声明
- **分发修改版须更换名称**，不得暗示与原版同源或获得原作者支持

原样分发未经修改的完整副本可以保留原名——附加条款不限制 GPLv3 允许的逐字分发。
