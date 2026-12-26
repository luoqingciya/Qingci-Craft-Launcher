// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useRef, useState } from "react";

import { revealCrashReport } from "../api";
import { formatSummary, type CrashSummary } from "../lib/crash";

/**
 * 崩溃摘要卡片。
 *
 * 放在日志上方：用户点「启动」后如果游戏崩了，第一眼应该看到「为什么」，
 * 而不是自己去几千行里翻。完整日志仍然在下面，想看细节随时能看。
 */
export function CrashCard({
  summary,
  onDismiss,
}: {
  summary: CrashSummary;
  onDismiss: () => void;
}) {
  const textRef = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState<"idle" | "done" | "manual">("idle");
  const [revealError, setRevealError] = useState<string | null>(null);

  async function copy() {
    const text = formatSummary(summary);
    try {
      await navigator.clipboard.writeText(text);
      setCopied("done");
    } catch {
      // 剪贴板 API 在非安全上下文里会被拒。退而求其次：把文本选中，让用户自己按 Ctrl+C。
      const element = textRef.current;
      if (element) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      setCopied("manual");
    }
  }

  async function reveal() {
    if (!summary.reportPath) {
      return;
    }
    setRevealError(null);
    try {
      await revealCrashReport(summary.reportPath);
    } catch (cause: unknown) {
      setRevealError(String(cause));
    }
  }

  return (
    <section className="mb-3 max-h-[42%] shrink-0 select-text overflow-y-auto [overflow-wrap:anywhere] rounded-xl bg-[var(--color-danger)]/10 p-3.5 ring-1 ring-inset ring-[var(--color-danger)]/30">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-medium text-[var(--color-danger)]">
            {summary.headline}
          </h3>

          {summary.lines.length > 0 && (
            <pre
              ref={textRef}
              tabIndex={0}
              className="mt-2 max-h-40 select-text overflow-y-auto whitespace-pre-wrap break-all font-mono text-[12px] leading-relaxed text-[var(--color-text-secondary)]"
            >
              {summary.lines.join("\n")}
            </pre>
          )}

          {summary.reportPath && (
            <p className="mt-2 break-all text-[12px] text-[var(--color-text-muted)]">
              崩溃报告：{summary.reportPath}
            </p>
          )}
        </div>

        <div className="sticky top-0 flex shrink-0 flex-col items-end gap-1">
          <button
            type="button"
            onClick={() => void copy()}
            className="rounded-md px-2 py-1 text-[12px] text-[var(--color-text-secondary)] ring-1 ring-inset ring-[var(--color-border-strong)] hover:bg-[var(--color-surface-hover)]"
          >
            {copied === "done" ? "已复制" : "复制摘要"}
          </button>
          {summary.reportPath && (
            <button
              type="button"
              onClick={() => void reveal()}
              className="rounded-md px-2 py-1 text-[12px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
            >
              打开报告
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-md px-2 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]"
          >
            收起
          </button>
        </div>
      </div>

      {copied === "manual" && (
        <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">
          已选中文本，按 Ctrl+C 复制。
        </p>
      )}
      {revealError && (
        <p className="mt-2 text-[12px] text-[var(--color-danger)]">{revealError}</p>
      )}
    </section>
  );
}
