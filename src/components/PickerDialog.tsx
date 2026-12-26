// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { composing, useModal } from "../lib/useModal";

/** 选择器里的一项。 */
export interface PickerItem {
  /** 唯一标识，同时作为回传值。 */
  id: string;
  /** 主文案，等宽显示（版本号、加载器版本）。 */
  label: string;
  /** 次要说明，如日期、来源。 */
  meta?: string;
  /** 右侧标签，如「快照」。 */
  badge?: string;
  /** 是否为「默认项」（如「无（原版）」），用强调色区分。 */
  accent?: boolean;
}

/** 一次最多渲染多少项。 */
const MAX_VISIBLE = 60;

/**
 * 命令面板式的选择器。
 *
 * 为什么不用 `<select>` 或长列表：Fabric 对一个游戏版本能列出上百个 loader 版本，
 * 原版清单有九百多个版本。下拉框里翻几十项既慢又难找，而「输入两个字就剩下几项」
 * 是这类选择最快的交互——所以这里统一成搜索框 + 键盘导航。
 *
 * 键盘：↑↓ 移动、Enter 选中、Esc 关闭。鼠标点选同样有效。
 */
export function PickerDialog({
  title,
  placeholder,
  items,
  selectedId,
  emptyHint = "没有匹配项",
  busy = false,
  error = null,
  onRetry,
  onPick,
  onClose,
}: {
  title: string;
  placeholder: string;
  items: PickerItem[];
  selectedId: string | null;
  emptyHint?: string;
  /** 正在拉取列表：此时「0 项」是没有意义的，要显示「正在读取」。 */
  busy?: boolean;
  /** 拉取失败的原因。**必须与「空列表」分开**：否则「连不上」会被读成「上游没有」。 */
  error?: string | null;
  /** 重新拉取。给了才显示「重试」。 */
  onRetry?: () => void;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const modal = useModal(onClose);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return items;
    }
    return items.filter((item) =>
      `${item.label} ${item.meta ?? ""}`.toLowerCase().includes(q)
    );
  }, [items, query]);

  const visible = busy || error !== null ? [] : filtered.slice(0, MAX_VISIBLE);
  const hidden = visible.length ? filtered.length - visible.length : 0;
  // 加载过程中或列表缩短后，Enter 始终作用于可见的高亮行。
  const active = visible[cursor] ? cursor : 0;
  const activeId = visible.length ? `${listId}-${active}` : undefined;

  // 高亮项滚进可视区：键盘连续按 ↓ 时不能跑到屏幕外。
  // 这是与 DOM 同步的副作用（不是 setState），所以用 effect 是对的。
  useEffect(() => {
    const current = activeId && document.getElementById(activeId);
    // jsdom 没有实现 scrollIntoView，测试环境下跳过即可。
    if (current) current.scrollIntoView?.({ block: "nearest" });
  }, [activeId]);

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (composing(event) || !visible.length) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor(Math.min(active + 1, visible.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor(Math.max(active - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) onPick(visible[active].id);
    }
  }

  return (
    <dialog
      {...modal}
      aria-modal="true"
      aria-label={title}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-0 m-0 h-full max-h-none w-full max-w-none bg-transparent pt-[12vh] text-[var(--color-text-primary)] backdrop:bg-black/40 backdrop:backdrop-blur-[1px]"
    >
      <div
        className="mx-auto flex max-h-[76vh] w-[560px] max-w-[92%] flex-col overflow-hidden rounded-2xl bg-[var(--color-surface-raised)] shadow-2xl ring-1 ring-[var(--color-border-strong)]"
      >
        <div className="flex shrink-0 items-center gap-3 border-b border-[var(--color-border-subtle)] px-4 py-3">
          <h2 className="max-w-[38%] text-[14px] font-semibold break-all">{title}</h2>
          <input
            ref={inputRef}
            aria-label={placeholder}
            aria-controls={listId}
            aria-activedescendant={activeId}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              // 查询变了就把高亮拉回第一项，否则会停在已不在列表里的位置。
              setCursor(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            spellCheck={false}
            className="min-w-0 flex-1 rounded-lg bg-[var(--color-surface)] px-3 py-2 text-[14px] ring-1 ring-inset ring-[var(--color-border-strong)] placeholder:text-[var(--color-text-muted)] focus:outline-2 focus:outline-[var(--color-accent)]"
          />
          <span className="shrink-0 text-[12px] tabular-nums text-[var(--color-text-muted)]">
            {busy ? "读取中" : error === null ? `${filtered.length} 项` : null}
          </span>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="-mr-1 rounded-lg p-2 text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
          >
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 4l10 10M14 4 4 14" />
            </svg>
          </button>
        </div>

        <div id={listId} role="group" aria-label={title} className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
          {error !== null ? (
            <div className="px-3 py-6">
              <p role="alert" className="select-text text-[13px] leading-relaxed [overflow-wrap:anywhere] text-[var(--color-danger)]">
                读取失败：{error}
              </p>
              {onRetry && (
                <button
                  type="button"
                  onClick={() => {
                    inputRef.current?.focus();
                    onRetry();
                  }}
                  className="mt-3 rounded-lg px-3 py-1.5 text-[12px] text-[var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-border-strong)] transition-colors hover:bg-[var(--color-surface-hover)]"
                >
                  重试
                </button>
              )}
            </div>
          ) : (
            visible.length === 0 && (
              <p role="status" className="px-3 py-6 text-[13px] [overflow-wrap:anywhere] text-[var(--color-text-muted)]">
                {busy ? "正在读取…" : emptyHint}
              </p>
            )
          )}

          {visible.map((item, index) => {
            const selected = item.id === selectedId;
            const highlighted = index === active;
            return (
              <button
                key={item.id}
                type="button"
                id={`${listId}-${index}`}
                aria-current={selected || undefined}
                tabIndex={-1}
                onMouseMove={() => setCursor(index)}
                onClick={() => onPick(item.id)}
                className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors ${
                  highlighted ? "bg-[var(--color-accent-soft)] ring-1 ring-inset ring-[var(--color-accent)]" : ""
                }`}
              >
                <span
                  className={`min-w-0 font-mono text-[14px] break-all ${
                    selected || item.accent
                      ? "text-[var(--color-accent-text)]"
                      : "text-[var(--color-text-primary)]"
                  }`}
                >
                  {item.label}
                </span>

                {item.badge && (
                  <span className="shrink-0 rounded bg-[var(--color-surface-hover)] px-1.5 py-0.5 text-[12px] text-[var(--color-warning)]">
                    {item.badge}
                  </span>
                )}

                <span className="ml-auto flex max-w-[50%] shrink-0 items-center gap-2">
                  {item.meta && (
                    <span className="min-w-0 text-right text-[12px] break-all tabular-nums text-[var(--color-text-muted)]">
                      {item.meta}
                    </span>
                  )}
                  {selected && (
                    <span className="shrink-0 rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-[12px] text-white">已选</span>
                  )}
                </span>
              </button>
            );
          })}

          {hidden > 0 && (
            <p className="px-3 py-2 text-[12px] text-[var(--color-text-muted)]">
              还有 {hidden} 项未显示，继续输入以缩小范围
            </p>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-[var(--color-border-subtle)] px-4 py-2 text-[12px] text-[var(--color-text-muted)]">
          <span>↑↓ 选择</span>
          <span>Enter 确认</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </dialog>
  );
}
