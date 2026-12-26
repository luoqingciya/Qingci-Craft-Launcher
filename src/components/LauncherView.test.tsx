// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as api from "../api";
import type { SettingsView, VersionSummary } from "../api";
import { LauncherView } from "./LauncherView";

const VERSIONS: VersionSummary[] = [
  { id: "26.3", type: "release", releaseTime: "2026-09-15T11:23:02+00:00" },
  { id: "26.4-snapshot-1", type: "snapshot", releaseTime: "2026-10-22T10:00:00+00:00" },
];

const SETTINGS: SettingsView = {
  gameDir: "C:\\game",
  defaultGameDir: "C:\\game",
  isCustom: false,
  fallbackReason: null,
  playerName: "清辞",
  memoryMb: null,
  javaPath: null,
  memoryRange: [512, 65536],
  selectedVersion: null,
  loaderVersion: null,
  loaderKind: null,
  downloadSource: "official",
  instances: [{ name: "默认", gameDir: "C:\\games\\qcl", isDefaultDir: false, active: true, selectedVersion: null, loaderVersion: null, loaderKind: null }],
  activeInstance: "默认",
};

function renderView(overrides: Partial<Parameters<typeof LauncherView>[0]> = {}) {
  const props = {
    versions: { status: "ready" as const, versions: VERSIONS },
    selected: null as string | null,
    loaders: [
      { version: "0.20.1", stable: true },
      { version: "0.21.0-beta.1", stable: false },
    ],
    loaderKind: "fabric" as const,
    onLoaderKindChange: vi.fn(),
    loader: "",
    loaderBusy: false,
    loaderError: null,
    onRetryLoaders: () => {},
    onRetryVersions: () => {},
    busy: false,
    progress: null,
    status: { running: false, version: null },
    logs: [],
    crash: null,
    account: null,
    restoring: false,
    msaLogin: false,
    loginPhase: { kind: "idle" as const },
    update: { kind: "idle" as const },
    portable: false,
    runtime: null,
    settings: SETTINGS,
    javaOptions: [],
    savingSettings: false,
    settingsError: null,
    message: null,
    error: null,
    onSelectVersion: vi.fn(),
    onLoaderChange: vi.fn(),
    onInstall: vi.fn(),
    onLaunch: vi.fn(),
    onStop: vi.fn(),
    onClearLogs: vi.fn(),
    onDismissCrash: vi.fn(),
    onLogin: vi.fn(),
    onCancelLogin: vi.fn(),
    onSignOut: vi.fn(),
    onCheckUpdate: vi.fn(),
    onInstallUpdate: vi.fn(),
    onSaveSettings: vi.fn(),
    onRefreshJava: vi.fn(),
    onSwitchInstance: vi.fn(),
    onCreateInstance: vi.fn(),
    onRenameInstance: vi.fn(),
    onDeleteInstance: vi.fn(),
    modCount: 63,
    onOpenGameDir: vi.fn(),
    onRefreshModCount: vi.fn(),
    onDismissMessage: vi.fn(),
    onDismissError: vi.fn(),
    ...overrides,
  };
  const view = render(<LauncherView {...props} />);
  return { ...props, rerenderView: (next: typeof overrides) => view.rerender(<LauncherView {...props} {...next} />) };
}

describe("LauncherView", () => {
  it("方向键切页并移动焦点，Home 和 End 回到两端", async () => {
    renderView();
    const home = screen.getByRole("tab", { name: "启动" });
    const about = screen.getByRole("tab", { name: "关于" });
    home.focus();
    await userEvent.keyboard("{ArrowLeft}");
    expect(about).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "关于" })).toBeVisible();
    await userEvent.keyboard("{ArrowRight}");
    expect(home).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(about).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(home).toHaveFocus();
    expect(about.tabIndex).toBe(-1);
  });

  it("恢复登录期间只允许检查文件，避免用离线身份启动", () => {
    renderView({ restoring: true, selected: "26.3" });
    expect(screen.getByRole("button", { name: /^启动游戏/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "安装 / 检查文件" })).toBeEnabled();
  });

  it("输入法确认不误提交实例，取消后可以继续输入", async () => {
    const { onCreateInstance } = renderView();
    await userEvent.click(screen.getByLabelText("新建实例"));
    const input = screen.getByLabelText("新实例名");
    await userEvent.type(input, "冒险");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(onCreateInstance).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByLabelText("新实例名")).toBeNull();
    await userEvent.click(screen.getByLabelText("新建实例"));
    expect(screen.getByLabelText("新实例名")).toHaveValue("冒险");
  });

  it("启动页显示设置读取失败原因", () => {
    renderView({ settings: null, settingsError: "权限不足" });
    expect(screen.getByRole("alert")).toHaveTextContent("读取设置失败：权限不足");
  });

  it("下载界面标注 BMCLAPI 来源（走镜像时）", () => {
    renderView({
      settings: { ...SETTINGS, downloadSource: "auto" },
      progress: { phase: "assets", completed: 1, total: 10, percent: 10, source: "bmclapi" },
    });

    expect(screen.getByRole("link", { name: "BMCLAPI" })).toBeInTheDocument();
  });

  it("左栏显示账户名与离线标记，顶栏显示未运行", () => {
    renderView();

    expect(screen.getByText("清辞")).toBeInTheDocument();
    expect(screen.getByText("离线账户")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("未运行");
  });

  it("构建支持登录时，离线状态下给「登录」入口", () => {
    renderView({ msaLogin: true });

    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
  });

  it("构建没内置客户端 ID 时不给登录入口", () => {
    // 给一个点了必然失败的按钮，比不给更糟。
    renderView({ msaLogin: false });

    expect(screen.queryByRole("button", { name: "登录" })).toBeNull();
  });

  it("已登录时显示账号名与正版标记，并能退出", async () => {
    const { onSignOut } = renderView({
      account: { name: "Notch", uuid: "069a79f444e94726a5befca90e38aaf5" },
      msaLogin: true,
    });

    expect(screen.getByText("Notch")).toBeInTheDocument();
    expect(screen.getByText("正版账户")).toBeInTheDocument();
    // 已登录时不该再出现登录入口
    expect(screen.queryByRole("button", { name: "登录" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "退出" }));
    expect(onSignOut).toHaveBeenCalled();
  });

  it("未选版本时主按钮是「选择版本」入口，点击打开选择器", async () => {
    renderView();

    // 点不动的按钮会让人以为程序坏了，所以未选版本时它是入口而不是死按钮。
    const button = screen.getByRole("button", { name: /^选择版本/ });
    expect(button).toBeEnabled();

    await userEvent.click(button);
    expect(screen.getByPlaceholderText("搜索版本号，如 1.20 或 26.3")).toBeInTheDocument();
  });

  it("在选择器里搜到并选中版本后关闭选择器", async () => {
    const props = renderView();

    await userEvent.click(screen.getByRole("button", { name: "更换版本" }));
    await userEvent.type(screen.getByRole("textbox"), "26.4");
    await userEvent.click(screen.getByText("26.4-snapshot-1"));

    expect(props.onSelectVersion).toHaveBeenCalledWith("26.4-snapshot-1");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("选中版本后主按钮显示启动，并显示版本号", () => {
    renderView({ selected: "26.3" });

    expect(screen.getByRole("button", { name: /^启动游戏/ })).toBeEnabled();
    // 版本行与按钮副标题都会显示 26.3。
    expect(screen.getAllByText("26.3").length).toBeGreaterThanOrEqual(2);
  });

  it("已选实例不必等在线版本清单加载完成就能启动", async () => {
    const { onLaunch } = renderView({ selected: "26.3", versions: { status: "loading" } });
    await userEvent.click(screen.getByRole("button", { name: /^启动游戏/ }));
    expect(onLaunch).toHaveBeenCalledOnce();
  });

  it("版本已锁定时清单失败仍能启动和重试，无需重新选择版本", async () => {
    const props = renderView({
      selected: "26.3",
      versions: { status: "failed", message: "网络超时" },
      onRetryVersions: vi.fn(),
    });
    expect(screen.getByRole("alert")).toHaveTextContent("版本清单读取失败：网络超时");
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(props.onRetryVersions).toHaveBeenCalledOnce();
    expect(props.onSelectVersion).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: /^启动游戏/ }));
    expect(props.onLaunch).toHaveBeenCalledOnce();
  });

  it("模组页沿用所选加载器的名称和版本", async () => {
    renderView({ selected: "1.21.1", loaderKind: "neoforge", loader: "21.1.72" });
    await userEvent.click(screen.getByRole("tab", { name: "模组" }));
    expect(screen.getByText(/1.21.1 · NeoForge 21.1.72/)).toBeInTheDocument();
  });

  it("运行中时启动禁用、停止可用，状态显示版本号", () => {
    renderView({ selected: "26.3", status: { running: true, version: "26.3" } });

    expect(screen.getByRole("button", { name: /游戏运行中/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "停止" })).toBeEnabled();
    expect(screen.getByRole("status")).toHaveTextContent("26.3");
  });

  it("加载器分两步：先选类型，再选版本", async () => {
    const props = renderView({ selected: "26.3" });

    await userEvent.click(screen.getByRole("button", { name: "更换加载器" }));

    // 第一步只有类型，不混入版本号——挤在一个列表里读不出层次。
    const kinds = within(screen.getByRole("dialog"));
    expect(kinds.getByText("选择加载器类型")).toBeInTheDocument();
    expect(kinds.getByText("无（原版）")).toBeInTheDocument();
    expect(kinds.getByText("Forge")).toBeInTheDocument();
    expect(kinds.queryByText("0.20.1")).not.toBeInTheDocument();

    await userEvent.click(kinds.getByText("Fabric"));

    // 第二步才是版本列表。
    const versions = within(screen.getByRole("dialog"));
    expect(versions.getByText("0.20.1")).toBeInTheDocument();
    expect(versions.getByText("测试版")).toBeInTheDocument();

    await userEvent.click(versions.getByText("0.20.1"));
    expect(props.onLoaderChange).toHaveBeenCalledWith("0.20.1");
  });

  it("未选加载器时「已选」显示在原版旁，不误标上次浏览的加载器", async () => {
    renderView({ selected: "26.3", loaderKind: "forge", loader: "" });
    await userEvent.click(screen.getByRole("button", { name: "更换加载器" }));
    const picker = within(screen.getByRole("dialog"));
    expect(picker.getByRole("button", { name: /无（原版）/ })).toHaveTextContent("已选");
    expect(picker.queryByText("当前加载器")).toBeNull();
  });

  it("选「无（原版）」时清空加载器", async () => {
    const props = renderView({ selected: "26.3", loader: "" });

    await userEvent.click(screen.getByRole("button", { name: "更换加载器" }));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByText("无（原版）")
    );

    expect(props.onLoaderChange).toHaveBeenCalledWith("");
  });

  it("选中加载器后主按钮副标题带上 Fabric", () => {
    renderView({ selected: "26.3", loader: "0.20.1" });

    expect(screen.getByText("26.3 · Fabric 0.20.1")).toBeInTheDocument();
  });

  it("未选版本时加载器入口禁用", () => {
    renderView();

    expect(screen.getByRole("button", { name: "更换加载器" })).toBeDisabled();
  });

  it("选定版本后版本行锁定，不再是可点入口", () => {
    // 换版本会让这个实例里已装的模组与文件对不上，所以选定即固定。
    renderView({ selected: "26.3" });

    expect(
      screen.queryByRole("button", { name: "更换版本" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "版本已固定" })
    ).toBeInTheDocument();
  });

  it("装了加载器后加载器行也锁定", () => {
    renderView({ selected: "26.3", loader: "0.20.1" });

    expect(
      screen.getByRole("button", { name: "加载器已固定" })
    ).toBeInTheDocument();
  });

  it("启动页可以直接新建实例，不用绕去设置页", async () => {
    const props = renderView();

    await userEvent.click(screen.getByRole("button", { name: "新建实例" }));
    await userEvent.type(screen.getByLabelText("新实例名"), "冒险");
    await userEvent.click(screen.getByRole("button", { name: "创建" }));

    expect(props.onCreateInstance).toHaveBeenCalledWith("冒险");
  });

  it("设置页与关于页各自渲染对应内容", async () => {
    renderView({ selected: "26.3" });

    await userEvent.click(screen.getByRole("tab", { name: "设置" }));
    expect(screen.getByText("游戏目录")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "关于" }));
    expect(screen.getByText(/GPL-3\.0/)).toBeInTheDocument();
    expect(screen.queryByText("游戏目录")).not.toBeInTheDocument();
  });

  it("主题按钮在深色/浅色之间切换", async ({ onTestFinished }) => {
    const saved = localStorage.getItem("qcl-theme");
    const root = document.documentElement;
    const previousTheme = root.dataset.theme;
    onTestFinished(() => {
      if (saved === null) {
        localStorage.removeItem("qcl-theme");
      } else {
        localStorage.setItem("qcl-theme", saved);
      }
      if (previousTheme === undefined) {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = previousTheme;
      }
    });

    // 初始主题由用例指定，不依赖系统或 jsdom 的配色偏好。
    localStorage.setItem("qcl-theme", "dark");
    renderView();

    await userEvent.click(screen.getByRole("button", { name: "切换到浅色模式" }));

    expect(screen.getByRole("button", { name: "切换到深色模式" })).toBeInTheDocument();
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("版本清单加载失败时，选择器说明原因并可重试，而不是假装还在加载", async () => {
    renderView({ versions: { status: "failed", message: "网络错误" } });

    await userEvent.click(screen.getByRole("button", { name: "更换版本" }));

    expect(screen.getByText(/读取失败：网络错误/)).toBeInTheDocument();
    // 「还没加载完」会让人一直等一个不会来的结果。
    expect(screen.queryByText("版本清单还没加载完")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
  });
});

describe("崩溃摘要", () => {
  it("有摘要时在日志上方显示卡片", () => {
    renderView({
      selected: "26.3",
      crash: {
        exitCode: 1,
        headline: "模组依赖或兼容性有问题，游戏在加载阶段退出",
        lines: ["Incompatible mod set!"],
        reportPath: null,
      },
    });

    expect(screen.getByText(/模组依赖或兼容性有问题/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制摘要" })).toBeInTheDocument();
  });

  it("没有摘要时不显示卡片", () => {
    renderView({ selected: "26.3", crash: null });

    expect(screen.queryByRole("button", { name: "复制摘要" })).not.toBeInTheDocument();
  });
});

describe("实例切换器", () => {
  const TWO = [
    {
      name: "默认",
      gameDir: "C:\\games\\qcl",
      isDefaultDir: false,
      active: true,
      selectedVersion: null,
      loaderVersion: null,
      loaderKind: null,
    },
    {
      name: "整合包",
      gameDir: "C:\\games\\pack",
      isDefaultDir: false,
      active: false,
      selectedVersion: null,
      loaderVersion: null,
      loaderKind: null,
    },
  ];

  it.each(["busy", "savingSettings"] as const)("%s 时锁定实例、加载器和版本操作", async (field) => {
    renderView({ settings: { ...SETTINGS, instances: TWO }, selected: "26.3", [field]: true });
    expect(screen.getByLabelText("切换实例")).toBeDisabled();
    expect(screen.getByLabelText("新建实例")).toBeDisabled();
    expect(screen.getByLabelText("更换加载器")).toBeDisabled();
    expect(screen.getByRole("button", { name: /^启动游戏/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("tab", { name: "设置" }));
    expect(screen.getByRole("button", { name: "新建" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "更改…" })).toBeDisabled();
    if (field === "savingSettings") expect(screen.getByLabelText("下载源")).toBeDisabled();
    else expect(screen.getByLabelText("下载源")).toBeEnabled();
  });

  it("切页保留设置草稿，撤销前避免跨实例误用", async () => {
    renderView({ settings: { ...SETTINGS, instances: TWO } });
    await userEvent.click(screen.getByRole("tab", { name: "设置" }));
    await userEvent.type(screen.getByLabelText("离线玩家名"), "二");
    await userEvent.click(screen.getByRole("tab", { name: "启动" }));
    expect(screen.getByRole("button", { name: "新建实例" })).toBeDisabled();
    expect(screen.getByRole("combobox", { name: "切换实例" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: /返回设置/ }));
    expect(screen.getByLabelText("离线玩家名")).toHaveValue("清辞二");
    await userEvent.click(screen.getByRole("button", { name: "撤销" }));
    await userEvent.click(screen.getByRole("tab", { name: "启动" }));
    expect(screen.getByRole("button", { name: "新建实例" })).toBeEnabled();
    expect(screen.getByRole("combobox", { name: "切换实例" })).toBeEnabled();
  });

  it("更新会重启启动器，游戏运行时暂不允许安装", async () => {
    renderView({ status: { running: true, version: "26.3" },
      update: { kind: "available", info: { version: "1.0", notes: null } } });
    await userEvent.click(screen.getByRole("tab", { name: /关于/ }));
    expect(screen.getByRole("button", { name: "下载并安装" })).toBeDisabled();
    expect(screen.getByText(/请等待游戏退出/)).toBeVisible();
  });

  it("安装更新期间留在关于页，完成后解锁导航", async () => {
    const info = { version: "1.0", notes: null };
    const props = renderView({ update: { kind: "available", info } });
    const view = screen.getByRole("tab", { name: /关于/ });
    await userEvent.click(view);
    expect(screen.getByRole("button", { name: "下载并安装" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "下载并安装" }));
    expect(props.onInstallUpdate).toHaveBeenCalledOnce();
    props.rerenderView({ update: { kind: "installing", info, percent: 40 } });
    expect(screen.getByRole("tab", { name: "模组" })).toBeDisabled();
    expect(screen.getByRole("tab", { name: "设置" })).toBeDisabled();
    props.rerenderView({ update: { kind: "installed" } });
    expect(screen.getByRole("tab", { name: "设置" })).toBeEnabled();
  });

  it("没有选版本时，保存中也不能打开版本选择器", () => {
    renderView({ savingSettings: true });
    expect(screen.getByLabelText("更换版本")).toBeDisabled();
    expect(screen.getByRole("button", { name: /^选择版本/ })).toBeDisabled();
  });

  it("只有一个实例时不占地方", () => {
    // 只有一个实例时切换器没有任何可选项，多一行只是噪音。
    renderView();

    expect(screen.queryByLabelText("切换实例")).toBeNull();
  });

  it("多个实例时出现在启动面板上", async () => {
    const onSwitch = vi.fn();
    renderView({
      settings: { ...SETTINGS, instances: TWO, activeInstance: "默认" },
      onSwitchInstance: onSwitch,
    });

    const select = screen.getByLabelText("切换实例");
    expect(select).toHaveValue("默认");

    await userEvent.selectOptions(select, "整合包");

    expect(onSwitch).toHaveBeenCalledWith("整合包");
  });
});

describe("启动页信息区", () => {
  it("显示游戏目录与已装模组数", () => {
    renderView({ modCount: 63 });

    expect(screen.getByText(/已装模组/)).toBeInTheDocument();
    expect(screen.getByText("63 个")).toBeInTheDocument();
    // 目录用等宽字体截断显示，完整路径放在 title 里。
    expect(screen.getByTitle(SETTINGS.gameDir)).toBeInTheDocument();
  });

  it("模组数没读出来时不显示 0", () => {
    // 0 会被读成「一个都没装」，那是错误信息。
    renderView({ modCount: null });

    expect(screen.getByText("读取中…")).toBeInTheDocument();
  });

  it("点目录会用系统文件管理器打开", async () => {
    const onOpen = vi.fn();
    renderView({ onOpenGameDir: onOpen });

    await userEvent.click(screen.getByTitle(SETTINGS.gameDir));

    expect(onOpen).toHaveBeenCalled();
  });
});

describe("账号恢复中", () => {
  it("恢复期间说「正在恢复登录」，不说「离线账户」", () => {
    // 恢复要花一到几秒。这段时间说「离线账户」，等刷新回来再跳成「正版账户」，
    // 用户看到的就是账号时有时无。
    renderView({ restoring: true, account: null, msaLogin: true });

    expect(screen.getByText("正在恢复登录…")).toBeInTheDocument();
    expect(screen.queryByText("离线账户")).toBeNull();
  });

  it("恢复期间不显示登录/退出按钮", () => {
    // 还不知道要不要登录，给个按钮只会让人点错。
    renderView({ restoring: true, account: null, msaLogin: true });

    expect(screen.queryByRole("button", { name: "登录" })).toBeNull();
    expect(screen.queryByRole("button", { name: "退出" })).toBeNull();
  });

  it("恢复结束后没有账号才说「离线账户」并给出登录入口", () => {
    renderView({ restoring: false, account: null, msaLogin: true });

    expect(screen.getByText("离线账户")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "登录" })).toBeInTheDocument();
  });

  it("恢复成功则显示账号名与正版账户", () => {
    renderView({
      restoring: false,
      account: { name: "Steve", uuid: "069a79f444e94726a5befca90e38aaf5" },
      msaLogin: true,
    });

    expect(screen.getByText("正版账户")).toBeInTheDocument();
    expect(screen.getByText("Steve")).toBeInTheDocument();
  });
});

describe("跨页模组操作", () => {
  afterEach(() => vi.restoreAllMocks());

  it("切回首页不会丢失进行中的更新检查或允许同时启动", async () => {
    vi.spyOn(api, "listModCategories").mockResolvedValue([]);
    vi.spyOn(api, "listMods").mockResolvedValue([
      { fileName: "old.jar", projectId: "p", versionNumber: "1" },
    ]);
    let finish!: (result: api.UpdateReport) => void;
    const check = vi.spyOn(api, "checkModUpdates")
      .mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    renderView({ selected: "26.3", loader: "0.20.1" });
    await userEvent.click(screen.getByRole("tab", { name: "模组" }));
    await userEvent.click(await screen.findByRole("tab", { name: "已安装 1" }));
    await userEvent.click(screen.getByRole("button", { name: "检查更新" }));
    await userEvent.click(screen.getByRole("tab", { name: "启动" }));
    expect(screen.getByRole("button", { name: /^启动游戏/ })).toBeDisabled();
    await userEvent.click(screen.getByRole("tab", { name: "模组" }));
    expect(screen.getByRole("button", { name: "检查中…" })).toBeDisabled();
    expect(check).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole("tab", { name: "启动" }));
    await act(async () => finish({ updates: [], incompatible: [], failed: [] }));
    expect(screen.getByRole("button", { name: /^启动游戏/ })).toBeEnabled();
    await userEvent.click(screen.getByRole("tab", { name: "模组" }));
    expect(await screen.findByText(/所有模组都是最新版本/)).toBeVisible();
  });

  it("按需加载模组页，离开后保留搜索条件", async () => {
    const categories = vi.spyOn(api, "listModCategories").mockResolvedValue([]);
    vi.spyOn(api, "listMods").mockResolvedValue([]);
    renderView({ selected: "26.3", loader: "0.20.1" });
    expect(categories).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("tab", { name: "模组" }));
    await userEvent.type(screen.getByLabelText("搜索 Modrinth 模组"), "iris");
    await userEvent.click(screen.getByRole("tab", { name: "启动" }));
    expect(screen.queryByRole("textbox", { name: "搜索 Modrinth 模组" })).toBeNull();
    await userEvent.click(screen.getByRole("tab", { name: "模组" }));
    expect(screen.getByLabelText("搜索 Modrinth 模组")).toHaveValue("iris");
  });
});
