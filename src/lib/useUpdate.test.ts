// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { checkForUpdate } from "./update";
import { useUpdate } from "./useUpdate";

vi.mock("./update", () => ({ checkForUpdate: vi.fn(), updateSupported: () => true }));

it("更新完成后解除安装状态，重复点击不会同时安装", async () => {
  let done!: () => void;
  const install = vi.fn(() => new Promise<void>((resolve) => { done = resolve; }));
  vi.mocked(checkForUpdate).mockResolvedValueOnce({
    info: { version: "1.0", notes: null }, install, discard: vi.fn(),
  });
  const { result } = renderHook(useUpdate);
  await waitFor(() => expect(result.current.state.kind).toBe("available"));
  act(() => {
    result.current.install();
    result.current.install();
  });
  expect(install).toHaveBeenCalledOnce();
  expect(result.current.state.kind).toBe("installing");
  await act(async () => done());
  expect(result.current.state.kind).toBe("installed");
});

it("更新安装失败后仍能重新检查", async () => {
  vi.mocked(checkForUpdate).mockResolvedValueOnce({
    info: { version: "1.0", notes: null },
    install: vi.fn().mockRejectedValue("文件被占用"),
    discard: vi.fn(),
  }).mockResolvedValueOnce(null);
  const { result } = renderHook(useUpdate);
  await waitFor(() => expect(result.current.state.kind).toBe("available"));
  await act(async () => result.current.install());
  expect(result.current.state).toEqual({ kind: "error", message: "文件被占用" });
  await act(async () => result.current.check());
  expect(result.current.state.kind).toBe("latest");
});
