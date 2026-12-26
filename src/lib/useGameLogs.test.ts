// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_LINES } from "./logs";
import { useGameLogs } from "./useGameLogs";

describe("useGameLogs", () => {
  const failed = { code: 1, durationSecs: 0.3, crashReport: null };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("同一帧的输出只安排一次刷新，跨帧保持顺序", () => {
    const { result } = renderHook(useGameLogs);
    const { pushLog } = result.current;
    act(() => {
      for (let i = 0; i < 1000; i++) {
        pushLog({ stream: "stdout", text: String(i) });
      }
    });
    expect(result.current.logs).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(1);

    act(() => vi.advanceTimersToNextFrame());
    expect(result.current.logs).toHaveLength(1000);
    expect(result.current.logs[0]).toMatchObject({ id: 1, text: "0" });
    act(() => {
      pushLog({ stream: "stderr", text: "错误" });
      vi.advanceTimersToNextFrame();
    });
    expect(result.current.logs.slice(-2)).toEqual([
      { id: 1000, stream: "stdout", text: "999" },
      { id: 1001, stream: "stderr", text: "错误" },
    ]);
  });

  it("退出时立即提交最后的错误，崩溃摘要无需等待下一帧", () => {
    const { result } = renderHook(useGameLogs);
    act(() => {
      result.current.pushLog({ stream: "stderr", text: "java.lang.OutOfMemoryError" });
      result.current.finishGame(failed);
    });
    expect(result.current.crash?.headline).toContain("内存不足");
    expect(result.current.logs.at(-1)?.text).toContain("游戏退出");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("同一帧内连续两局只诊断最后一局，历史仍然能翻阅", () => {
    const { result } = renderHook(useGameLogs);
    act(() => {
      result.current.beginSection("第一局");
      result.current.pushLog({ stream: "stderr", text: "Incompatible mod set!" });
      result.current.finishGame(failed);
      result.current.beginSection("实例名也含 Mod resolution");
      result.current.pushLog({ stream: "stderr", text: "java.lang.OutOfMemoryError" });
      result.current.finishGame(failed);
    });
    expect(result.current.logs).toHaveLength(6);
    expect(result.current.logs[1].text).toBe("Incompatible mod set!");
    expect(result.current.crash?.headline).toContain("内存不足");
    expect(result.current.crash?.lines).toEqual(["java.lang.OutOfMemoryError"]);
  });

  it("本局恰好填满缓冲区时，退出行不会在诊断前挤掉第一行错误", () => {
    const { result } = renderHook(useGameLogs);
    act(() => {
      result.current.beginSection("启动");
      result.current.pushLog({ stream: "stderr", text: "java.lang.OutOfMemoryError" });
      for (let i = 1; i < MAX_LINES; i++) {
        result.current.pushLog({ stream: "stdout", text: String(i) });
      }
      result.current.finishGame(failed);
    });
    expect(result.current.logs).toHaveLength(MAX_LINES);
    expect(result.current.crash?.headline).toContain("内存不足");
  });

  it("清空或收起后不从旧日志重新生成摘要", () => {
    const { result } = renderHook(useGameLogs);
    act(() => {
      result.current.pushLog({ stream: "stderr", text: "Incompatible mod set!" });
      result.current.finishGame(failed);
    });
    act(() => result.current.dismissCrash());
    expect(result.current.crash).toBeNull();
    expect(result.current.logs).toHaveLength(2);
    act(() => {
      result.current.beginSection("再次启动");
      result.current.pushLog({ stream: "stderr", text: "java.lang.OutOfMemoryError" });
      result.current.finishGame(failed);
    });
    expect(result.current.crash?.headline).toContain("内存不足");
    act(() => result.current.clearLogs());
    expect(result.current.logs).toEqual([]);
    expect(result.current.crash).toBeNull();
  });

  it("清空同时丢弃已显示和待刷新的日志，后续输出仍能显示", () => {
    const { result } = renderHook(useGameLogs);
    act(() => {
      result.current.pushLog({ stream: "stdout", text: "已显示" });
      vi.advanceTimersToNextFrame();
    });
    act(() => {
      result.current.pushLog({ stream: "stdout", text: "待刷新" });
      result.current.clearLogs();
    });
    expect(result.current.logs).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    act(() => {
      result.current.pushLog({ stream: "stdout", text: "新日志" });
      vi.advanceTimersToNextFrame();
    });
    expect(result.current.logs).toEqual([{ id: 3, stream: "stdout", text: "新日志" }]);
  });

  it("动画帧暂停时积满一批就提交，恢复后仍只保留最近的日志", () => {
    const { result } = renderHook(useGameLogs);
    act(() => {
      for (let i = 0; i <= MAX_LINES; i++) {
        result.current.pushLog({ stream: "stdout", text: String(i) });
      }
    });
    expect(result.current.logs).toHaveLength(MAX_LINES);
    act(() => vi.advanceTimersToNextFrame());
    expect(result.current.logs).toHaveLength(MAX_LINES);
    expect(result.current.logs[0].id).toBe(2);
    expect(result.current.logs.at(-1)?.id).toBe(MAX_LINES + 1);
  });

  it("卸载时取消待刷新的动画帧", () => {
    const { result, unmount } = renderHook(useGameLogs);
    act(() => result.current.pushLog({ stream: "stdout", text: "待刷新" }));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});
