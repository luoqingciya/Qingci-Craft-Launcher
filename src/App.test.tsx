// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import App from "./App";
import * as api from "./api";

type Handler = (event: { payload: unknown }) => void;
const listeners = new Map<string, Handler>();
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, callback: Handler) => {
    listeners.set(name, callback);
    return () => listeners.delete(name);
  },
}));
vi.mock("./lib/useUpdate", () => ({ useUpdate: () => ({ state: { kind: "idle" } }) }));
vi.mock("./lib/useAccount", () => ({ useAccount: () => ({ phase: { kind: "idle" } }) }));
vi.mock("./api", async (load) => ({
  ...await load<typeof import("./api")>(),
  getSettings: vi.fn(),
  launchGame: vi.fn(),
  switchInstance: vi.fn(),
  createInstance: vi.fn(),
  deleteInstance: vi.fn(),
  saveSettings: vi.fn(),
  listJava: vi.fn(async () => []),
  runtimeInfo: async () => ({ installed: false, msaLogin: false }),
  gameStatus: vi.fn(async () => ({ running: false, version: null })),
  listVersions: vi.fn(),
  listLoaders: vi.fn(async () => []),
  listMods: async () => [],
}));

const settings: api.SettingsView = {
  gameDir: "/game", defaultGameDir: "/game", isCustom: false, fallbackReason: null,
  playerName: "Player", memoryMb: null, memoryRange: [512, 65536], javaPath: null,
  selectedVersion: "1.20.1", loaderKind: "forge", loaderVersion: "47.2.0",
  downloadSource: "auto", instances: [], activeInstance: "默认",
};

it("换源保存后重查清单和加载器，过期请求不能覆盖新源的结果", async () => {
  vi.mocked(api.getSettings).mockResolvedValue(settings);
  vi.mocked(api.saveSettings).mockResolvedValue({ ...settings, downloadSource: "official" });
  let failOldRequest!: (error: Error) => void;
  vi.mocked(api.listVersions)
    .mockReturnValueOnce(new Promise((_, reject) => { failOldRequest = reject; }))
    .mockResolvedValueOnce([{ id: "1.20.1", type: "release", releaseTime: "2023-06-12" }]);

  render(<App />);
  expect(await screen.findByRole("button", { name: /^启动游戏/ })).toBeEnabled();
  await userEvent.click(screen.getByRole("tab", { name: "设置" }));
  await userEvent.selectOptions(screen.getByLabelText("下载源"), "official");
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  await screen.findByText("设置已保存");
  expect(api.listVersions).toHaveBeenCalledTimes(2);
  expect(api.listLoaders).toHaveBeenCalledTimes(2);
  expect(api.listLoaders).toHaveBeenLastCalledWith("1.20.1", "forge");

  await userEvent.click(screen.getByRole("tab", { name: "启动" }));
  await act(async () => failOldRequest(new Error("旧源连接失败")));
  expect(screen.getByText(/正式版 · 2023-06-12/)).toBeInTheDocument();
  expect(screen.queryByText(/旧源连接失败/)).not.toBeInTheDocument();
});

it("实例记录已移除但目录清理失败时，同步当前实例并保留错误提示", async () => {
  const remaining: api.InstanceView = {
    name: "默认", gameDir: "/game", isDefaultDir: true, active: true,
    selectedVersion: null, loaderKind: null, loaderVersion: null,
  };
  const removed = { ...remaining, name: "旧整合包", gameDir: "/instances/old",
    isDefaultDir: false, canDeleteFiles: true };
  vi.mocked(api.getSettings)
    .mockResolvedValueOnce({ ...settings, activeInstance: removed.name, gameDir: removed.gameDir,
      isCustom: true, instances: [removed, { ...remaining, active: false }] })
    .mockResolvedValueOnce({ ...settings, selectedVersion: null, loaderKind: null,
      loaderVersion: null, instances: [remaining] });
  vi.mocked(api.listVersions).mockResolvedValue([]);
  vi.mocked(api.deleteInstance).mockRejectedValueOnce("已移除实例，但删除目录失败");

  render(<App />);
  await userEvent.click(screen.getByRole("tab", { name: "设置" }));
  await userEvent.click(await screen.findByTitle("选择是否同时删除文件夹"));
  await userEvent.click(screen.getByRole("button", { name: "连文件夹删除" }));
  expect(await screen.findByText(/已移除实例，但删除目录失败/)).toBeInTheDocument();
  expect(screen.queryByText("旧整合包")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /默认\s*当前/ })).toBeDisabled();
});

function crashBeforeLaunchReturns() {
  listeners.get(api.GAME_LOG_EVENT)!({ payload: { stream: "stderr", text: "Incompatible mod set!" } });
  listeners.get(api.GAME_EXIT_EVENT)!({ payload: { code: 1, durationSecs: 0.1, crashReport: null } });
}

it("游戏立即退出时以退出事件为准，迟到的启动结果和初始状态不能覆盖它", async () => {
  vi.mocked(api.getSettings).mockResolvedValue(settings);
  vi.mocked(api.listVersions).mockResolvedValue([]);
  let statusReady!: (status: api.GameStatus) => void;
  vi.mocked(api.gameStatus).mockReturnValueOnce(new Promise((resolve) => { statusReady = resolve; }));
  vi.mocked(api.launchGame).mockImplementationOnce(async () => crashBeforeLaunchReturns());

  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: /^启动游戏/ }));
  expect(api.launchGame).toHaveBeenCalledWith("1.20.1", "47.2.0", "forge");
  expect(await screen.findByRole("heading", { name: /模组依赖/ })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^启动游戏/ })).toBeEnabled();
  await act(async () => statusReady({ running: true, version: "1.20.1" }));
  expect(screen.getByRole("status")).toHaveTextContent("未运行");
  expect(screen.getByRole("button", { name: "停止" })).toBeDisabled();
});

it("启动命令失败时记录错误，清除上一局的崩溃卡片并保留历史", async () => {
  vi.mocked(api.getSettings).mockResolvedValue(settings);
  vi.mocked(api.listVersions).mockResolvedValue([]);
  vi.mocked(api.launchGame)
    .mockImplementationOnce(async () => crashBeforeLaunchReturns())
    .mockRejectedValueOnce("没有可用的 Java");

  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: /^启动游戏/ }));
  await screen.findByRole("heading", { name: /模组依赖/ });
  await userEvent.click(screen.getByRole("button", { name: /^启动游戏/ }));
  expect(await screen.findByText("没有可用的 Java")).toBeInTheDocument();
  expect(screen.getByRole("log")).toHaveTextContent("启动失败：没有可用的 Java");
  expect(screen.getByRole("log")).toHaveTextContent("Incompatible mod set!");
  expect(screen.queryByRole("button", { name: "复制摘要" })).toBeNull();
});

it("切换实例后收起之前的崩溃摘要，日志按实例分隔", async () => {
  vi.mocked(api.listVersions).mockClear();
  vi.mocked(api.listJava).mockClear();
  const active = {
    name: "默认", gameDir: "/game", active: true, isDefaultDir: true,
    selectedVersion: "1.20.1", loaderKind: "forge", loaderVersion: "47.2.0",
  };
  const other = { ...active, name: "生存", gameDir: "/survival", isDefaultDir: false };
  vi.mocked(api.getSettings).mockResolvedValue({
    ...settings, instances: [active, { ...other, active: false }],
  });
  vi.mocked(api.switchInstance).mockResolvedValue({
    ...settings, activeInstance: other.name, gameDir: other.gameDir, isCustom: true,
    instances: [{ ...active, active: false }, other],
  });
  vi.mocked(api.listVersions).mockResolvedValue([]);
  vi.mocked(api.launchGame).mockImplementationOnce(async () => crashBeforeLaunchReturns());

  render(<App />);
  await userEvent.click(await screen.findByRole("button", { name: /^启动游戏/ }));
  await screen.findByRole("heading", { name: /模组依赖/ });
  await userEvent.selectOptions(screen.getByLabelText("切换实例"), other.name);
  expect(await screen.findByText(/已切换到实例「生存」/)).toBeInTheDocument();
  expect(api.listVersions).toHaveBeenCalledTimes(1);
  expect(api.listJava).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("log")).toHaveTextContent("Incompatible mod set!");
  expect(screen.queryByRole("button", { name: "复制摘要" })).toBeNull();
});

it("启动页新建失败时可见原因，保留原名，成功切换后收起输入", async () => {
  vi.mocked(api.getSettings).mockResolvedValueOnce(settings);
  vi.mocked(api.listVersions).mockResolvedValue([]);
  vi.mocked(api.createInstance).mockRejectedValueOnce("名称已存在")
    .mockResolvedValueOnce({ ...settings, activeInstance: "冒险2" });
  render(<App />);
  await screen.findByRole("button", { name: /^启动游戏/ });
  await userEvent.click(screen.getByLabelText("新建实例"));
  await userEvent.type(screen.getByLabelText("新实例名"), "冒险{Enter}");
  expect(await screen.findByRole("alert")).toHaveTextContent("名称已存在");
  expect(screen.getByLabelText("新实例名")).toHaveValue("冒险");
  await userEvent.type(screen.getByLabelText("新实例名"), "2{Enter}");
  expect(await screen.findByText("冒险2")).toBeVisible();
  expect(screen.queryByLabelText("新实例名")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});
