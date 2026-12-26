// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { open } from "@tauri-apps/plugin-dialog";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { testDownloadSources, type JavaOption, type SettingsView } from "../api";
import { SettingsPanel } from "./SettingsPanel";

vi.mock("../api", () => ({ testDownloadSources: vi.fn() }));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

beforeEach(() => {
  vi.mocked(testDownloadSources).mockReset();
  vi.mocked(open).mockReset();
});

function settings(overrides: Partial<SettingsView> = {}): SettingsView {
  return {
    gameDir: "C:\\games\\qcl",
    defaultGameDir: "C:\\games\\qcl",
    isCustom: false,
    fallbackReason: null,
    playerName: "Player",
    memoryMb: null,
    javaPath: null,
    memoryRange: [512, 65536],
    selectedVersion: null,
    loaderVersion: null,
    loaderKind: null,
    downloadSource: "auto",
    instances: [{ name: "默认", gameDir: "C:\\games\\qcl", isDefaultDir: false, active: true, selectedVersion: null, loaderVersion: null, loaderKind: null }],
    activeInstance: "默认",
    ...overrides,
  };
}

const JAVA: JavaOption[] = [
  { path: "C:\\jdk-26\\bin\\java.exe", version: "26.0.2", major: 26, source: "JAVA_HOME" },
  { path: "C:\\jre-21\\bin\\java.exe", version: "21.0.12", major: 21, source: "系统安装目录" },
];

function panelProps(overrides: Partial<SettingsView> = {}) {
  return {
    settings: settings(overrides),
    javaOptions: JAVA,
    saving: false,
    error: null,
    onSave: vi.fn(),
    onRefreshJava: vi.fn(),
    onSwitchInstance: vi.fn(),
    onCreateInstance: vi.fn(),
    onRenameInstance: vi.fn(),
    onDeleteInstance: vi.fn(),
  };
}

function renderPanel(overrides: Partial<SettingsView> = {}, onSave = vi.fn()) {
  render(<SettingsPanel {...panelProps(overrides)} onSave={onSave} />);
  return onSave;
}

describe("SettingsPanel", () => {
  it("显示当前设置值", () => {
    renderPanel({ memoryMb: 4096 });

    expect(screen.getByDisplayValue("C:\\games\\qcl")).toBeInTheDocument();
    expect(screen.getByDisplayValue("Player")).toBeInTheDocument();
    expect(screen.getByDisplayValue("4096")).toBeInTheDocument();
  });

  it("未改动时「保存」与「撤销」都禁用", () => {
    renderPanel();

    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();
  });

  it("改动后可以保存，提交的是去空白后的值", async () => {
    const onSave = renderPanel();

    const nameInput = screen.getByLabelText("离线玩家名");
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "  清辞  ");

    const saveButton = screen.getByRole("button", { name: "保存" });
    expect(saveButton).toBeEnabled();
    await userEvent.click(saveButton);

    expect(onSave).toHaveBeenCalledWith({
      gameDir: null,
      playerName: "清辞",
      memoryMb: null,
      javaPath: null,
      downloadSource: null,
      installerProxy: null,
    });
  });

  it("撤销回到原值", async () => {
    renderPanel();

    const nameInput = screen.getByLabelText("离线玩家名");
    await userEvent.clear(nameInput);
    await userEvent.type(nameInput, "别的名字");
    expect(screen.getByDisplayValue("别的名字")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "撤销" }));

    expect(screen.getByDisplayValue("Player")).toBeInTheDocument();
  });

  it("同实例刷新时保留已编辑字段，更新其他字段，保存后采用规范化值", async () => {
    const props = { ...panelProps(), embedded: true, onDirtyChange: vi.fn() };
    const { rerender } = render(<SettingsPanel {...props} />);
    const player = screen.getByLabelText("离线玩家名");
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
    await userEvent.clear(player);
    await userEvent.type(player, "  Alex  ");
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByLabelText("新实例名")).toBeDisabled();

    const updated = settings({ memoryMb: 4096, selectedVersion: "1.21.1" });
    rerender(<SettingsPanel {...props} settings={updated} />);
    expect(player).toHaveValue("  Alex  ");
    expect(screen.getByRole("slider")).toHaveValue("4096");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ playerName: "Alex", memoryMb: 4096 }));

    rerender(<SettingsPanel {...props} settings={updated} saving />);
    expect(player).toBeDisabled();
    rerender(<SettingsPanel {...props} settings={{ ...updated, playerName: "Alex" }} />);
    expect(player).toHaveValue("Alex");
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByLabelText("新实例名")).toBeEnabled();
  });

  it("保存失败后保留草稿，撤销后清除本地校验提示并恢复实例操作", async () => {
    const props = { ...panelProps(), embedded: true, onDirtyChange: vi.fn() };
    const { rerender } = render(<SettingsPanel {...props} />);
    const player = screen.getByLabelText("离线玩家名");
    await userEvent.type(player, "X");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    rerender(<SettingsPanel {...props} error="磁盘只读" />);
    expect(screen.getByRole("alert")).toHaveTextContent("磁盘只读");
    rerender(<SettingsPanel {...props} settings={settings({ memoryMb: 4096 })} />);
    expect(player).toHaveValue("PlayerX");
    await userEvent.clear(player);
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("alert")).toHaveTextContent("玩家名不能为空");
    expect(player).toBeInvalid();
    await userEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(screen.getByLabelText("新实例名")).toBeEnabled();
  });

  it("滑块调整内存后保存新值", async () => {
    const onSave = renderPanel({ memoryMb: 4096 });

    // range 输入没法用键盘逐字输入，直接派发 change。
    fireEvent.change(screen.getByLabelText("最大内存"), { target: { value: "6144" } });
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ memoryMb: 6144 }));
  });

  it("未指定内存时滑块禁用并显示「官方默认」", () => {
    renderPanel({ memoryMb: null });

    const slider = screen.getByLabelText("最大内存") as HTMLInputElement;
    expect(slider).toBeDisabled();
    // 停在下限之上只是显示位置，不代表已经指定了值。
    expect(slider.value).toBe("2048");
    expect(screen.getByText("官方默认")).toBeInTheDocument();
  });

  it("取消「跟随官方默认」后滑块可用，并从 2 GB 起", async () => {
    renderPanel({ memoryMb: null });

    await userEvent.click(screen.getByLabelText("跟随官方默认"));

    const slider = screen.getByLabelText("最大内存") as HTMLInputElement;
    expect(slider).not.toBeDisabled();
    expect(slider.value).toBe("2048");
  });

  it("勾上「跟随官方默认」时提交 null", async () => {
    const onSave = renderPanel({ memoryMb: 4096 });

    await userEvent.click(screen.getByLabelText("跟随官方默认"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ memoryMb: null }));
  });

  it("玩家名为空时拒绝保存", async () => {
    const onSave = renderPanel();

    await userEvent.clear(screen.getByLabelText("离线玩家名"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText("玩家名不能为空")).toBeInTheDocument();
  });

  it("Java 下拉包含「自动」与已探测到的安装", () => {
    renderPanel();

    const select = screen.getByLabelText("Java 运行时");
    expect(select).toHaveValue("");
    expect(screen.getByRole("option", { name: "自动选择（按版本要求）" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /26\.0\.2/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /21\.0\.12/ })).toBeInTheDocument();
  });

  it("选择 Java 后保存会提交路径", async () => {
    const onSave = renderPanel();

    await userEvent.selectOptions(screen.getByLabelText("Java 运行时"), JAVA[0].path);
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ javaPath: JAVA[0].path }));
  });

  it("探测列表之外的已保存 Java 路径仍然可见，可以改回自动", async () => {
    const javaPath = "/opt/jdk/bin/java";
    const onSave = renderPanel({ javaPath });
    const select = screen.getByLabelText("Java 运行时");
    expect(select).toHaveValue(javaPath);
    expect(screen.getByRole("option", { name: /手动指定/ })).toHaveTextContent(javaPath);

    await userEvent.selectOptions(select, "");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ javaPath: null }));
  });

  it("浏览时允许选择没有扩展名的 Java，保存所选文件", async () => {
    const javaPath = "/opt/my jdk/bin/java";
    vi.mocked(open).mockResolvedValue(javaPath);
    const onSave = renderPanel();

    await userEvent.click(screen.getByRole("button", { name: "浏览 Java 可执行文件" }));
    expect(vi.mocked(open).mock.calls[0][0]).not.toHaveProperty("filters");
    expect(screen.getByLabelText("Java 运行时")).toHaveValue(javaPath);
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ javaPath }));
  });

  it.each([
    ["更改…", "游戏目录", true],
    ["浏览 Java 可执行文件", "Java 运行时", false],
  ] as const)("%s 失败和取消都提示且不改动原值", async (button, field, directory) => {
    vi.mocked(open).mockRejectedValueOnce("权限不足").mockResolvedValueOnce(null);
    renderPanel();
    const control = screen.getByRole("button", { name: button });
    await userEvent.click(control);
    expect(open).toHaveBeenCalledWith(expect.objectContaining({ directory, multiple: false }));
    expect(screen.getByRole("alert")).toHaveTextContent("权限不足");
    await userEvent.click(control);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(`已取消选择，${field}未变更。`)).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  });

  it("目录草稿在实例使用期间暂停保存，解锁后可继续", async () => {
    const props = panelProps();
    const { rerender } = render(<SettingsPanel {...props} />);
    fireEvent.change(screen.getByLabelText("游戏目录"), { target: { value: "D:/game" } });
    rerender(<SettingsPanel {...props} instanceLocked />);
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("结束后再保存目录更改");
    rerender(<SettingsPanel {...props} />);
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(props.onSave).toHaveBeenCalledWith(expect.objectContaining({ gameDir: "D:/game" }));
  });

  it("显示回退原因与外部错误", () => {
    render(
      <SettingsPanel
        settings={settings({ fallbackReason: "C:\\Program Files 不可写，已回退到 D:\\data" })}
        javaOptions={[]}
        saving={false}
        error="保存失败：磁盘只读"
        onSave={vi.fn()}
        onRefreshJava={vi.fn()}
        onSwitchInstance={vi.fn()}
        onCreateInstance={vi.fn()}
        onRenameInstance={vi.fn()}
        onDeleteInstance={vi.fn()}
      />,
    );

    expect(screen.getByText(/已回退到 D:\\data/)).toBeInTheDocument();
    expect(screen.getByText(/磁盘只读/)).toBeInTheDocument();
  });

  it("自定义目录回退后只改下载源，仍保留原配置目录", async () => {
    const onSave = renderPanel({
      isCustom: true,
      fallbackReason: "当前目录不可写",
      gameDir: "D:\\fallback",
    });
    await userEvent.selectOptions(screen.getByLabelText("下载源"), "bmclapi");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ gameDir: "C:\\games\\qcl" }));
  });

  it("即使自定义目录和默认目录相同，恢复默认仍提交 null", async () => {
    const onSave = renderPanel({ isCustom: true });

    await userEvent.click(screen.getByRole("button", { name: "恢复默认" }));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ gameDir: null }));
  });
});

describe("下载源", () => {
  it("默认自动选择，选择镜像后只改下载源", async () => {
    const onSave = renderPanel();
    const select = screen.getByLabelText("下载源");
    expect(select).toHaveValue("auto");
    expect(screen.getByRole("link", { name: "BMCLAPI" })).toBeInTheDocument();

    await userEvent.selectOptions(select, "bmclapi");
    expect(screen.getByText(/镜像不可用时改用官方源/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ downloadSource: "bmclapi", gameDir: null }));
  });

  it("显式选择仅官方会保存 official，测试前不访问镜像", async () => {
    const onSave = renderPanel();
    await userEvent.selectOptions(screen.getByLabelText("下载源"), "official");
    expect(screen.getByText(/不会切换到镜像/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ downloadSource: "official" }));
    expect(testDownloadSources).not.toHaveBeenCalled();
  });

  it("改回自动选择时提交 null", async () => {
    const onSave = renderPanel({ downloadSource: "bmclapi" });
    await userEvent.selectOptions(screen.getByLabelText("下载源"), "auto");
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ downloadSource: null }));
  });

  it("点击测试才请求两个源，分别显示成功和失败，不改动设置", async () => {
    vi.mocked(testDownloadSources).mockResolvedValue([
      { source: "official", elapsedMs: 5000, error: "超时" },
      { source: "bmclapi", elapsedMs: 126, error: null },
    ]);
    const onSave = renderPanel({ downloadSource: "official" });
    expect(testDownloadSources).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "测试下载源" });
    expect(button).toHaveAccessibleDescription(/官方和 BMCLAPI/);
    await userEvent.click(button);

    expect(testDownloadSources).toHaveBeenCalledOnce();
    expect(await screen.findByText("126 ms")).toBeInTheDocument();
    expect(screen.getByText(/连接失败：超时/)).toBeInTheDocument();
    expect(screen.getByLabelText("下载源")).toHaveValue("official");
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("测试命令失败后可重新测试", async () => {
    vi.mocked(testDownloadSources).mockRejectedValueOnce("服务不可用").mockResolvedValueOnce([
      { source: "official", elapsedMs: 201, error: null },
    ]);
    renderPanel();
    const button = screen.getByRole("button", { name: "测试下载源" });
    await userEvent.click(button);
    expect(await screen.findByText(/测试失败：服务不可用/)).toBeInTheDocument();
    await userEvent.click(button);
    expect(await screen.findByText("201 ms")).toBeInTheDocument();
    expect(screen.queryByText(/服务不可用/)).not.toBeInTheDocument();
  });
});

describe("实例管理", () => {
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

  it("列出全部实例并标出当前那个", () => {
    renderPanel({ instances: TWO, activeInstance: "默认" });

    expect(screen.getByText("默认")).toBeInTheDocument();
    expect(screen.getByText("整合包")).toBeInTheDocument();
    expect(screen.getByText("当前")).toBeInTheDocument();
  });

  it("切到同目录的不同实例时，清空旧实例的编辑内容和校验提示", async () => {
    const props = { ...panelProps({ instances: TWO }), onDirtyChange: vi.fn() };
    const { rerender } = render(<SettingsPanel {...props} />);
    await userEvent.clear(screen.getByLabelText("离线玩家名"));
    await userEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    const next = settings({
      activeInstance: "整合包",
      instances: TWO.map((item) => ({ ...item, active: !item.active, gameDir: TWO[0].gameDir })),
      playerName: "Steve",
    });
    rerender(<SettingsPanel {...props} settings={next} />);
    expect(screen.getByLabelText("离线玩家名")).toHaveValue("Steve");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
  });

  it("点击另一个实例就切换过去", async () => {
    const onSwitch = vi.fn();
    render(
      <SettingsPanel
        settings={settings({ instances: TWO, activeInstance: "默认" })}
        javaOptions={[]}
        saving={false}
        error={null}
        onSave={vi.fn()}
        onRefreshJava={vi.fn()}
        onSwitchInstance={onSwitch}
        onCreateInstance={vi.fn()}
        onRenameInstance={vi.fn()}
        onDeleteInstance={vi.fn()}
      />,
    );

    await userEvent.click(screen.getByText("整合包"));

    expect(onSwitch).toHaveBeenCalledWith("整合包");
  });

  it("新建实例会去掉首尾空白", async () => {
    const onCreate = vi.fn();
    render(
      <SettingsPanel
        settings={settings({ instances: TWO, activeInstance: "默认" })}
        javaOptions={[]}
        saving={false}
        error={null}
        onSave={vi.fn()}
        onRefreshJava={vi.fn()}
        onSwitchInstance={vi.fn()}
        onCreateInstance={onCreate}
        onRenameInstance={vi.fn()}
        onDeleteInstance={vi.fn()}
      />,
    );

    await userEvent.type(screen.getByLabelText("新实例名"), "  生存  ");
    await userEvent.click(screen.getByRole("button", { name: "新建" }));

    expect(onCreate).toHaveBeenCalledWith("生存");
  });

  it("新建和重命名通过回车提交，输入法选词时忽略回车，Esc 取消", async () => {
    const props = panelProps({ instances: TWO });
    render(<SettingsPanel {...props} />);
    const create = screen.getByLabelText("新实例名");
    await userEvent.type(create, " 生存 ");
    fireEvent.keyDown(create, { key: "Enter", isComposing: true });
    fireEvent.keyDown(create, { key: "Enter", keyCode: 229 });
    expect(props.onCreateInstance).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(props.onCreateInstance).toHaveBeenCalledWith("生存");
    await userEvent.keyboard("{Escape}");
    expect(create).toHaveValue("");

    await userEvent.click(screen.getAllByRole("button", { name: "重命名" })[1]);
    const rename = screen.getByLabelText("重命名后的实例名");
    expect(rename).toHaveFocus();
    await userEvent.clear(rename);
    await userEvent.type(rename, " 休闲 ");
    fireEvent.keyDown(rename, { key: "Enter", isComposing: true });
    expect(props.onRenameInstance).not.toHaveBeenCalled();
    await userEvent.keyboard("{Enter}");
    expect(props.onRenameInstance).toHaveBeenCalledWith("整合包", "休闲");
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByLabelText("重命名后的实例名")).toBeNull();
  });

  it("只剩一个实例时不能移除", () => {
    // 删到一个不剩会让界面没有可用的目录，后端也会拒绝——按钮直接禁用更早。
    renderPanel({ instances: [TWO[0]], activeInstance: "默认" });

    expect(screen.getByRole("button", { name: "移除" })).toBeDisabled();
  });

  it("重命名会提交新名字", async () => {
    const onRename = vi.fn();
    render(
      <SettingsPanel
        settings={settings({ instances: TWO, activeInstance: "默认" })}
        javaOptions={[]}
        saving={false}
        error={null}
        onSave={vi.fn()}
        onRefreshJava={vi.fn()}
        onSwitchInstance={vi.fn()}
        onCreateInstance={vi.fn()}
        onRenameInstance={onRename}
        onDeleteInstance={vi.fn()}
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: "重命名" })[1]);
    const input = screen.getByLabelText("重命名后的实例名");
    await userEvent.clear(input);
    await userEvent.type(input, "模组服");
    await userEvent.click(screen.getByRole("button", { name: "确定" }));

    expect(onRename).toHaveBeenCalledWith("整合包", "模组服");
  });
});

describe("移除实例", () => {
  const TWO_INSTANCES = [
    {
      name: "默认",
      gameDir: "C:\\games\\qcl",
      isDefaultDir: false,
      canDeleteFiles: true,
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

  it("后端未确认目录可以删除时只允许移除记录", async () => {
    renderPanel({ instances: TWO_INSTANCES.map((item) => ({ ...item, canDeleteFiles: false })) });
    await userEvent.click(screen.getAllByRole("button", { name: "移除" })[0]);
    expect(screen.getByText(/此处将保留全部文件/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "仅移除" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "连文件夹删除" })).toBeNull();
  });

  it("先问一次，再让用户选「仅移除」还是「连文件夹删除」", async () => {
    // 删文件不可逆，所以不能一个按钮直接执行。
    const onDelete = vi.fn();
    render(
      <SettingsPanel
        settings={settings({ instances: TWO_INSTANCES, activeInstance: "默认" })}
        javaOptions={[]}
        saving={false}
        error={null}
        onSave={vi.fn()}
        onRefreshJava={vi.fn()}
        onSwitchInstance={vi.fn()}
        onCreateInstance={vi.fn()}
        onRenameInstance={vi.fn()}
        onDeleteInstance={onDelete}
      />
    );

    await userEvent.click(screen.getAllByRole("button", { name: "移除" })[0]);
    expect(onDelete).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByRole("button", { name: "连文件夹删除" })
    );
    expect(onDelete).toHaveBeenCalledWith("默认", true);
  });

  it("「仅移除」不会要求删除文件", async () => {
    const onDelete = vi.fn();
    render(
      <SettingsPanel
        settings={settings({ instances: TWO_INSTANCES, activeInstance: "默认" })}
        javaOptions={[]}
        saving={false}
        error={null}
        onSave={vi.fn()}
        onRefreshJava={vi.fn()}
        onSwitchInstance={vi.fn()}
        onCreateInstance={vi.fn()}
        onRenameInstance={vi.fn()}
        onDeleteInstance={onDelete}
      />
    );

    await userEvent.click(screen.getAllByRole("button", { name: "移除" })[0]);
    await userEvent.click(screen.getByRole("button", { name: "仅移除" }));

    expect(onDelete).toHaveBeenCalledWith("默认", false);
  });
});
