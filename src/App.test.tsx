// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { render, screen } from "@testing-library/react";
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
  downloadSource: "official", instances: [], activeInstance: "默认",
};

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
