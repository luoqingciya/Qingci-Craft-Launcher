// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useState } from "react";

import type { Account, GameStatus, VersionSummary } from "../api";
import type { InstanceView } from "../api";

/**
 * 「启动」页的左栏：账户 + 当前版本 + 启动按钮。
 *
 * 把这三块放在同一栏，是因为它们回答的是同一个问题——「我现在点一下会启动什么」。
 *
 * 版本与加载器都用「点击打开选择器」而不是下拉框：原版清单九百多项、
 * 加载器上百项，下拉框里翻不动。选择器带搜索与键盘导航（见 PickerDialog）。
 */
export function LaunchPanel({
  playerName,
  account,
  restoring,
  msaLogin,
  instances,
  activeInstance,
  selected,
  selectedVersion,
  loaderLabel,
  hasLoader,
  busy,
  status,
  settingsDirty,
  selectionLocked,
  onPickVersion,
  onPickLoader,
  onLaunch,
  onInstall,
  onStop,
  onLogin,
  onSignOut,
  onSwitchInstance,
  onCreateInstance,
  gameDir,
  modCount,
  onOpenGameDir,
}: {
  /** 离线玩家名。已登录时界面显示的是账号名，这里只是回落值。 */
  playerName: string;
  /** 已登录的账号，未登录为 `null`。 */
  account: Account | null;
  /** 是否仍在恢复上次的登录。 */
  restoring: boolean;
  /** 本次构建是否内置了微软登录能力。 */
  msaLogin: boolean;
  /** 已知实例，用于切换器。 */
  instances: InstanceView[];
  /** 当前实例名。 */
  activeInstance: string;
  selected: string | null;
  selectedVersion: VersionSummary | undefined;
  /** 当前加载器的显示文案，如「无（原版）」或「Fabric 0.20.1」。 */
  loaderLabel: string;
  /** 当前实例是否已经装了加载器。加载器选定后同样不允许再改。 */
  hasLoader: boolean;
  busy: boolean;
  status: GameStatus;
  settingsDirty: boolean;
  selectionLocked: boolean;
  onPickVersion: () => void;
  onPickLoader: () => void;
  onLaunch: () => void;
  onInstall: () => void;
  onStop: () => void;
  onLogin: () => void;
  onSignOut: () => void;
  /** 切换实例：整套游戏目录跟着换。 */
  onSwitchInstance: (name: string) => void;
  /** 在当前实例旁边直接新建一个实例，不必绕去设置页。 */
  onCreateInstance: (name: string) => void;
  /** 当前实例的游戏目录，点一下用系统文件管理器打开。 */
  gameDir: string;
  /** 已安装的模组数量；`null` 表示还没读出来。 */
  modCount: number | null;
  onOpenGameDir: () => void;
}) {
  const running = status.running;
  const displayName = account?.name ?? playerName;
  const initial = displayName.trim().charAt(0) || "?";
  // 版本一旦选定就锁住，加载器装过也锁住：这两样决定了这个实例里装着哪套文件，
  // 事后改动会让已装的模组与版本对不上（用户实际踩到过）。
  const versionLocked = selected !== null;
  const loaderLocked = hasLoader;
  const [creatingInstance, setCreatingInstance] = useState(false);
  const [newInstanceName, setNewInstanceName] = useState("");

  const instanceLocked = selectionLocked || settingsDirty;
  function submitInstance() {
    const name = newInstanceName.trim();
    if (!name || instanceLocked) {
      return;
    }
    // 成功切换后由父组件按实例名重建，失败时保留输入便于修改。
    onCreateInstance(name);
  }
  // 恢复期间「还没有账号」和「还没查完」看起来一样，必须分开说：
  // 直接说「离线账户」再跳成「正版账户」，用户看到的就是账号时有时无。
  const accountLabel = restoring
    ? "正在恢复登录…"
    : account
      ? "正版账户"
      : "离线账户";
  const accountDot = restoring
    ? "bg-[var(--color-text-muted)]"
    : account
      ? "bg-[var(--color-success)]"
      : "bg-[var(--color-warning)]";

  return (
    <div className="flex h-full flex-col gap-4">
      {/*
        一张卡装下「账户 → 实例 → 版本 → 加载器 → 目录/模组」，用发丝线分隔。
        原来是两张带间隙的卡片，视觉上是「一摞盒子」；合成一张之后层级更清楚，
        而且这些行都属于「这台机器上玩什么」这件事，本来就不该分开。

        卡片吃满剩余高度（`flex-1`），中段的空档留在卡**内部**——比留一块
        面板底色的空洞更像「留白」，而不是「没做完」。
      */}
      <section className="launch-details flex min-h-0 flex-1 flex-col overflow-y-auto [&>*]:shrink-0 rounded-2xl bg-[var(--color-surface-raised)] ring-1 ring-inset ring-[var(--color-border-subtle)]">
        {/* 账户 */}
        <div className="flex items-center gap-3 bg-gradient-to-r from-[var(--color-accent-soft)] to-transparent p-4">
          <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[var(--color-accent)] to-[var(--color-accent-strong)] text-[22px] font-semibold text-white shadow-[0_8px_20px_-8px_var(--color-accent-shadow)]">
            {initial}
          </span>
          <div className="min-w-0 flex-1">
            <div title={displayName} className="truncate text-[16px] font-semibold">{displayName}</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
              <span className={`h-1.5 w-1.5 rounded-full ${accountDot}`} />
              {accountLabel}
            </div>
          </div>
          {restoring ? null : account ? (
            <button
              type="button"
              onClick={onSignOut}
              disabled={running}
              className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] text-[var(--color-text-secondary)] ring-1 ring-inset ring-[var(--color-border-strong)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-50"
            >
              退出
            </button>
          ) : (
            msaLogin && (
              <button
                type="button"
                onClick={onLogin}
                disabled={running}
                className="shrink-0 rounded-lg px-2.5 py-1 text-[12px] text-[var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-border-strong)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-50"
              >
                登录
              </button>
            )
          )}
        </div>

        <div className="h-px bg-[var(--color-border-subtle)]" />

        {/* 实例行常驻：即使只有一个实例，也要有地方新建——否则新建实例只能去设置页，
            而「换个版本玩」的正常操作是新建一个实例，不是改当前实例。 */}
        <div className="flex items-center gap-3 px-4 py-3">
          <span className="min-w-0 flex-1 text-[12px] text-[var(--color-text-muted)]">
            实例
          </span>
          {creatingInstance ? (
            <span className="flex items-center gap-1.5">
              <input
                autoFocus
                value={newInstanceName}
                disabled={instanceLocked}
                onChange={(event) => setNewInstanceName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                  if (event.key === "Enter") {
                    submitInstance();
                  }
                  if (event.key === "Escape") {
                    setCreatingInstance(false);
                  }
                }}
                placeholder="实例名"
                aria-label="新实例名"
                className="w-28 rounded-lg bg-[var(--color-surface)] px-2.5 py-1.5 text-[13px] text-[var(--color-text-primary)] ring-1 ring-inset ring-[var(--color-border-subtle)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
              />
              <button
                type="button"
                onClick={submitInstance}
                disabled={instanceLocked || !newInstanceName.trim()}
                className="rounded-lg px-2 py-1.5 text-[13px] text-[var(--color-accent-text)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-50"
              >
                创建
              </button>
              <button
                type="button"
                onClick={() => setCreatingInstance(false)}
                className="rounded-lg px-2 py-1.5 text-[13px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
              >
                取消
              </button>
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              {instances.length > 1 ? (
                <span className="relative">
                  <select
                    title={activeInstance}
                    value={activeInstance}
                    onChange={(event) => onSwitchInstance(event.target.value)}
                    disabled={instanceLocked}
                    aria-label="切换实例"
                    className="max-w-[150px] appearance-none rounded-lg bg-[var(--color-surface)] py-1.5 pl-2.5 pr-7 text-[13px] text-[var(--color-text-primary)] ring-1 ring-inset ring-[var(--color-border-subtle)] transition-colors hover:ring-[var(--color-border-strong)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-60"
                  >
                    {instances.map((instance) => (
                      <option key={instance.name} value={instance.name}>
                        {instance.name}
                      </option>
                    ))}
                  </select>
                  <Chevron className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[var(--color-text-muted)]" />
                </span>
              ) : (
                <span title={activeInstance} className="max-w-[150px] truncate text-[13px] text-[var(--color-text-primary)]">
                  {activeInstance}
                </span>
              )}
              <button
                type="button"
                onClick={() => setCreatingInstance(true)}
                disabled={instanceLocked}
                aria-label="新建实例"
                title="新建实例"
                className="rounded-lg bg-[var(--color-accent-soft)] px-2.5 py-1.5 text-[13px] font-medium text-[var(--color-accent-text)] transition-colors hover:ring-1 disabled:opacity-60"
              >
                ＋ 新建
              </button>
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={versionLocked ? undefined : onPickVersion}
          disabled={selectionLocked}
          aria-disabled={selectionLocked || versionLocked}
          aria-label={versionLocked ? "版本已固定" : "更换版本"}
          title={versionLocked ? LOCK_HINT : undefined}
          className={`flex w-full items-center gap-3 px-4 py-3 text-left disabled:opacity-60 ${
            versionLocked
              ? "cursor-default"
              : "group transition-colors hover:bg-[var(--color-surface-hover)]"
          }`}
        >
          <div className="min-w-0 flex-1">
            <div className="text-[12px] text-[var(--color-text-muted)]">版本</div>
            <div title={selected ?? undefined} className="mt-0.5 truncate font-mono text-[16px] text-[var(--color-text-primary)]">
              {selected ?? "未选择"}
            </div>
            {selectedVersion && (
              <div className="mt-0.5 text-[12px] text-[var(--color-text-muted)]">
                {selectedVersion.type === "release" ? "正式版" : "快照"} ·{" "}
                {selectedVersion.releaseTime.slice(0, 10)}
              </div>
            )}
          </div>
          {versionLocked ? (
            <Lock className="shrink-0 text-[var(--color-text-muted)]" />
          ) : (
            <Chevron className="shrink-0 text-[var(--color-text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--color-accent-text)]" />
          )}
        </button>

        <div className="h-px bg-[var(--color-border-subtle)]" />

        <button
          type="button"
          onClick={loaderLocked ? undefined : onPickLoader}
          disabled={selectionLocked || !selected}
          aria-disabled={selectionLocked || !selected || loaderLocked}
          aria-label={loaderLocked ? "加载器已固定" : "更换加载器"}
          title={loaderLocked ? LOCK_HINT : undefined}
          className={`flex w-full items-center gap-3 px-4 py-3 text-left disabled:opacity-60 ${
            loaderLocked
              ? "cursor-default"
              : "group transition-colors hover:bg-[var(--color-surface-hover)]"
          }`}
        >
          <div className="min-w-0 flex-1">
            <div className="text-[12px] text-[var(--color-text-muted)]">加载器</div>
            <div title={loaderLabel} className="mt-0.5 truncate text-[14px] text-[var(--color-text-primary)]">
              {selected ? loaderLabel : "先选择版本"}
            </div>
          </div>
          {loaderLocked ? (
            <Lock className="shrink-0 text-[var(--color-text-muted)]" />
          ) : (
            <Chevron className="shrink-0 text-[var(--color-text-muted)] transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-[var(--color-accent-text)]" />
          )}
        </button>

        {versionLocked && (
          <p className="px-4 pb-3 text-[12px] text-[var(--color-text-secondary)]">
            {loaderLocked ? "更换版本或加载器" : "更换游戏版本"}请新建实例
          </p>
        )}

        {/* 把信息行推到底部：中段的空档留在卡内，读起来是留白而不是空洞。 */}
        <div className="mt-auto" />
        <div className="h-px bg-[var(--color-border-subtle)]" />

        {/* 静默信息区：目录能点开，模组数一眼可见。字号比上面小一档，
            不让它跟「版本/加载器」这些主信息抢注意力。 */}
        <div className="flex flex-col gap-1 px-4 py-3">
          <button
            type="button"
            onClick={onOpenGameDir}
            title={gameDir}
            disabled={!gameDir}
            className="group flex min-h-6 items-center gap-2 text-left"
          >
            <span className="shrink-0 text-[12px] text-[var(--color-text-muted)]">游戏目录</span>
            <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-text-secondary)] transition-colors group-hover:text-[var(--color-accent-text)] group-hover:underline">
              {gameDir}
            </span>
            <span className="shrink-0 text-[12px] text-[var(--color-text-muted)] transition-colors group-hover:text-[var(--color-accent-text)]">
              打开
            </span>
          </button>
          <div className="flex items-baseline gap-2">
            <span className="shrink-0 text-[12px] text-[var(--color-text-muted)]">已装模组</span>
            <span className="text-[12px] text-[var(--color-text-secondary)]">
              {modCount === null ? "读取中…" : `${modCount} 个`}
            </span>
          </div>
        </div>
      </section>

      <div className="flex flex-col gap-2">
        {/* 没选版本时不要给一个点不动的死按钮：直接变成「选择版本」的入口。 */}
        <button
          type="button"
          onClick={selected ? onLaunch : onPickVersion}
          disabled={selectionLocked || (!!selected && restoring)}
          title={
            running ? "游戏正在运行" : selected && restoring ? "正在恢复登录" : selectionLocked ? "正在处理，请稍候" : selected ? undefined : "先选择一个版本"
          }
          className="flex h-16 flex-col items-center justify-center gap-0.5 rounded-xl bg-[var(--color-accent)] text-white shadow-[0_10px_24px_-10px_var(--color-accent-shadow)] transition-all hover:bg-[var(--color-accent-strong)] hover:shadow-[0_14px_28px_-12px_var(--color-accent-shadow)] active:translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)] disabled:bg-[var(--color-surface-raised)] disabled:text-[var(--color-text-muted)] disabled:shadow-none disabled:ring-1 disabled:ring-inset disabled:ring-[var(--color-border-subtle)]"
        >
          <span className="flex items-center gap-2 text-[16px] font-semibold">
            {selected && !running && (
              <svg aria-hidden viewBox="0 0 16 16" className="size-4" fill="currentColor">
                <path d="M3 2.7a1 1 0 0 1 1.5-.87l9 5.3a1 1 0 0 1 0 1.74l-9 5.3A1 1 0 0 1 3 13.3Z" />
              </svg>
            )}
            {selected ? (running ? "游戏运行中" : "启动游戏") : "选择版本"}
          </span>
          <span className="max-w-full truncate px-3 text-[12px]">
            {selected && restoring ? "正在恢复登录…" : selected
              ? loaderLabel === "无（原版）"
                ? selected
                : `${selected} · ${loaderLabel}`
              : "还没有选择版本"}
          </span>
        </button>

        <div className="flex gap-2">
          <button
            type="button"
            onClick={onInstall}
            disabled={selectionLocked || !selected}
            className="h-10 flex-1 rounded-xl text-[13px] text-[var(--color-text-secondary)] ring-1 ring-inset ring-[var(--color-border-strong)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-40"
          >
            {busy ? "处理中…" : "安装 / 检查文件"}
          </button>
          <button
            type="button"
            onClick={onStop}
            disabled={!running}
            className="h-10 rounded-xl px-4 text-[13px] text-[var(--color-danger)] ring-1 ring-inset ring-[var(--color-danger)]/40 transition-colors hover:bg-[var(--color-danger)]/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-danger)] disabled:text-[var(--color-text-muted)] disabled:ring-[var(--color-border-subtle)]"
          >
            停止
          </button>
        </div>
      </div>
    </div>
  );
}

/** 版本 / 加载器锁定后的说明：告诉用户为什么点不动，以及该怎么做。 */
const LOCK_HINT = "版本与加载器选定后已固定，如需更换请新建实例";

/**
 * 锁图标：表示这一行已固定。
 *
 * 不用「置灰 + 禁止点击」：置灰看起来像加载失败或没有权限，
 * 而这里的意思是「已经定好了」——锁比灰更准确。
 */
function Lock({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      className={`h-3.5 w-3.5 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    >
      <rect x="3.5" y="7" width="9" height="6" rx="1.5" />
      <path d="M5.8 7V5.4a2.2 2.2 0 0 1 4.4 0V7" strokeLinecap="round" />
    </svg>
  );
}

/**
 * 右向箭头：可点击行的通用暗示。
 *
 * 用它替代原来那两个字「更换」——整行本来就可点，文字显得啰嗦，
 * 而箭头在悬停时轻微右移，比静态文字更能说明「点这里会展开」。
 */
function Chevron({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      className={`h-3.5 w-3.5 ${className}`}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
    >
      <path d="M6 3.5 10.5 8 6 12.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
