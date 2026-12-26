// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { memo, useEffect, useMemo, useRef, useState } from "react";

import { copyText } from "../lib/clipboard";
import {
  MAX_LINES,
  explainNoise,
  filterLogs,
  levelOf,
  type LogEntry,
  type LogLevel,
} from "../lib/logs";

/** 级别筛选的选项。`all` 不是 `LogLevel`，所以单独列出来。 */
const FILTERS: { id: LogLevel | "all"; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "info", label: "信息" },
  { id: "warn", label: "警告" },
  { id: "error", label: "错误" },
];

/** 判定「贴着底部」的容差（像素）。留一点余量，避免舍入误差让跟随意外断开。 */
const STICK_THRESHOLD = 40;

/**
 * 日志面板。
 *
 * 与版本列表一样不画外框，由布局决定边界。日志用等宽字体、行高收紧，
 * 让同一屏能看到更多行——排查问题时行数比字号重要。
 */
export function LogPanel({ logs, onClear }: { logs: LogEntry[]; onClear: () => void }) {
  const container = useRef<HTMLDivElement>(null);

  const [level, setLevel] = useState<LogLevel | "all">("all");
  const [query, setQuery] = useState("");
  const [copyLabel, setCopyLabel] = useState("复制");
  const copyTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(copyTimer.current), []);

  const visible = useMemo(() => filterLogs(logs, level, query), [logs, level, query]);
  const filtered = visible.length !== logs.length;

  /**
   * 是否跟随到底部。
   *
   * 用「用户有没有滚开」这个状态判断，而不是每次量「离底部多远」：
   * 游戏启动时第一批日志是一次性灌进来的，此刻 `scrollTop` 还是 0 而内容已经
   * 超过一屏——按距离算就判定「用户不在底部」，于是永远不跟随。
   * 只有用户自己滚动时才更新这个标志，内容增长不会影响它。
   */
  const stick = useRef(true);

  useEffect(() => {
    const element = container.current;
    if (!element) {
      return;
    }

    // 清空后重新开始跟随。
    if (logs.length === 0) {
      stick.current = true;
      return;
    }

    // 一行都没筛出来时不滚动——那会把滚动条按到底，解除筛选后位置就丢了。
    if (stick.current && visible.length > 0) {
      element.scrollTop = element.scrollHeight;
    }
  }, [logs, visible]);

  function resetFilters() {
    setQuery("");
    setLevel("all");
    stick.current = true;
  }

  function handleScroll() {
    const element = container.current;
    if (!element) {
      return;
    }
    stick.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD;
  }

  async function copyVisible() {
    // 只复制**看得见的**行：筛出错误再复制，是排查时最常见的用法。
    const ok = await copyText(visible.map((log) => log.text).join("\n"));
    window.clearTimeout(copyTimer.current);
    setCopyLabel(ok ? "已复制" : "复制失败");
    copyTimer.current = window.setTimeout(() => setCopyLabel("复制"), 2000);
  }

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 pb-2">
        <h2 className="text-[16px] font-semibold">
          日志
        </h2>
        <div className="flex items-center gap-1">
          <span className="mr-1 text-[12px] tabular-nums text-[var(--color-text-muted)]">
            {filtered
              ? `${visible.length} / ${logs.length} 行`
              : logs.length >= MAX_LINES
                ? `最近 ${MAX_LINES} 行`
                : `${logs.length} 行`}
          </span>
          <ToolButton onClick={() => void copyVisible()} disabled={visible.length === 0}>
            <span aria-live="polite">{copyLabel}</span>
          </ToolButton>
          <ToolButton onClick={() => { resetFilters(); onClear(); }} disabled={logs.length === 0}>
            清空
          </ToolButton>
        </div>
      </div>

      {/* 筛选条只在有日志时出现：空面板上摆一排点不动的按钮只是噪音。 */}
      {logs.length > 0 && (
        <div className="flex shrink-0 items-center gap-3 pb-3">
          <div role="group" aria-label="按级别筛选" className="flex items-center gap-0.5">
            {FILTERS.map((item) => {
              const active = level === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLevel(item.id)}
                  className={`rounded-lg px-2.5 py-1.5 text-[13px] transition-colors ${
                    active
                      ? "bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent-text)]"
                      : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-secondary)]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="筛选日志…"
            spellCheck={false}
            aria-label="筛选日志"
            className="min-w-0 flex-1 rounded-md bg-[var(--color-surface-raised)] px-3 py-1.5 text-[13px] ring-1 ring-inset ring-[var(--color-border-subtle)] outline-none placeholder:text-[var(--color-text-muted)] focus:ring-[var(--color-accent)]"
          />
        </div>
      )}

      <div
        ref={container}
        role="log"
        tabIndex={0}
        aria-live="polite"
        aria-label="游戏日志"
        onScroll={handleScroll}
        className="min-h-0 flex-1 select-text overflow-y-auto rounded-xl bg-[var(--color-log-surface)] p-3 ring-1 ring-inset ring-[var(--color-border-subtle)]"
      >
        {logs.length === 0 ? (
          <div className="flex min-h-full flex-col items-center justify-center gap-3 text-[13px] text-[var(--color-text-secondary)]">
            <svg aria-hidden viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="size-10 text-[var(--color-text-muted)]">
              <rect x="2" y="5" width="28" height="22" rx="4" />
              <path d="m8 12 4 4-4 4m8 0h6" />
            </svg>
            启动游戏后，输出会实时显示在这里。
          </div>
        ) : visible.length === 0 ? (
          <div className="flex min-h-full items-center justify-center gap-2 text-[13px] text-[var(--color-text-secondary)]">
            <p>没有符合条件的日志。</p>
            <button type="button" className="rounded px-2 py-1 text-[var(--color-accent-text)] hover:underline" onClick={resetFilters}>
              重置筛选
            </button>
          </div>
        ) : (
          <pre className="whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-[12px] leading-[1.75]">
            {visible.map((log) => (
              <LogRow key={log.id} log={log} />
            ))}
          </pre>
        )}
      </div>
    </section>
  );
}

// 追加日志会保留旧行的对象引用，避免每次刷新都重新分析数千行文本。
const LogRow = memo(function LogRow({ log }: { log: LogEntry }) {
  // 已知无害的提示单独标一下：玩家看到 WARNING 会以为坏了。
  const noise = explainNoise(log.text);
  const level = levelOf(log);
  return (
    <div
      className={level === "warn"
        ? "border-l-2 border-[var(--color-warning)] pl-1.5 text-[var(--color-warning)]"
        : level === "error" ? "text-[var(--color-danger)]"
        : log.stream === "system" ? "text-[var(--color-accent-text)]"
        : "text-[var(--color-text-primary)]"}
    >
      {noise && (
        <span
          title={noise}
          className="mr-1.5 inline-block cursor-help rounded bg-[var(--color-surface-hover)] px-1 text-[12px] text-[var(--color-text-muted)] align-middle"
        >
          可忽略
        </span>
      )}
      {log.text}
    </div>
  );
});

/** 标题栏上的小按钮。 */
function ToolButton({
  onClick,
  disabled,
  children,
}: {
  onClick: () => void;
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="rounded-md px-2 py-1 text-[13px] text-[var(--color-text-secondary)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-30"
    >
      {children}
    </button>
  );
}
