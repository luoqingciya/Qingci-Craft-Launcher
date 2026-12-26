// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useCallback, useEffect, useRef, useState } from "react";

import type { GameExitEvent } from "../api";
import { summarizeCrash, type CrashSummary } from "./crash";
import { appendLogs, MAX_LINES, type LogEntry } from "./logs";

interface History {
  logs: LogEntry[];
  crash: CrashSummary | null;
}

/** 同一帧内的游戏输出合并提交，避免每一行都复制日志并刷新整个启动器。 */
export function useGameLogs() {
  const [{ logs, crash }, setHistory] = useState<History>({ logs: [], crash: null });
  const nextId = useRef(0);
  const sectionStart = useRef(0);
  const pending = useRef<LogEntry[]>([]);
  const frame = useRef<number | null>(null);

  const cancelFrame = useCallback(() => {
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
  }, []);

  useEffect(() => cancelFrame, [cancelFrame]);

  const flush = useCallback(() => {
    frame.current = null;
    // React 可能稍后才运行更新函数，下一批要用独立的数组。
    const batch = pending.current;
    pending.current = [];
    setHistory((previous) => ({ ...previous, logs: appendLogs(previous.logs, batch) }));
  }, []);

  const pushLog = useCallback((entry: Omit<LogEntry, "id">) => {
    pending.current.push({ ...entry, id: ++nextId.current });
    // 窗口最小化时动画帧可能暂停，积满一批也要提交以限制内存。
    if (entry.stream === "system" || pending.current.length >= MAX_LINES) {
      cancelFrame();
      flush();
    } else if (frame.current === null) {
      frame.current = requestAnimationFrame(flush);
    }
  }, [cancelFrame, flush]);

  const dismissCrash = useCallback(() => {
    setHistory((previous) => previous.crash ? { ...previous, crash: null } : previous);
  }, []);

  // 旧日志仍可翻阅。用递增的行号分局，缓冲截断、清空或命名中带错误关键词都不影响分界。
  const beginSection = useCallback((text: string) => {
    pushLog({ stream: "system", text: `—— ${text} ——` });
    sectionStart.current = nextId.current;
    dismissCrash();
  }, [dismissCrash, pushLog]);

  const finishGame = useCallback(({ code, durationSecs, crashReport }: GameExitEvent) => {
    cancelFrame();
    const batch = pending.current;
    pending.current = [];
    const start = sectionStart.current;
    const exit: LogEntry = {
      id: ++nextId.current,
      stream: "system",
      text: `—— 游戏退出（${code ?? "被终止"}），运行 ${durationSecs.toFixed(1)} 秒 ——`,
    };
    // 先合并还没刷新的末尾，再诊断本局。退出分隔行最后追加，以免挤掉第一条错误。
    setHistory((previous) => {
      const lines = batch.length ? appendLogs(previous.logs, batch) : previous.logs;
      const current = lines.filter((line) => line.id > start && line.stream !== "system");
      return {
        logs: appendLogs(lines, [exit]),
        crash: summarizeCrash(current, code, crashReport),
      };
    });
  }, [cancelFrame]);

  const clearLogs = useCallback(() => {
    cancelFrame();
    pending.current = [];
    setHistory({ logs: [], crash: null });
  }, [cancelFrame]);

  return { logs, crash, pushLog, beginSection, finishGame, clearLogs, dismissCrash };
}
