// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useEffect, useRef, useState } from "react";

import { version } from "../../package.json";
import type { RuntimeInfo } from "../api";
// 用已生成好的 128px 图标而不是 929 KB 的源文件：界面里最大也只显示 56px。
import iconUrl from "../../src-tauri/icons/128x128.png";
import { copyText } from "../lib/clipboard";
import type { UpdateState } from "../lib/useUpdate";
import { ExternalLink } from "./ExternalLink";

/**
 * 下载页地址：便携版用户要自己去换 exe。
 *
 * 指向 GitHub Releases 而不是 COS 的目录：COS 的 `/releases/` 在没开静态网站
 * 或对象列表时访问会 403，而且那里也没有版本说明。
 */
const DOWNLOAD_URL = "https://github.com/luoqingciya/Qingci-Craft-Launcher/releases/latest";

/**
 * 关于页。
 *
 * 这里的信息都是**用户需要知道、但主界面放不下**的内容：版本号、更新、
 * 许可证、以及「这不是官方启动器」的免责声明。放在标签页里而不是弹窗里，
 * 是因为它可能被截图、被复制，弹窗容易被误关。
 */
export function AboutPanel({
  update,
  portable,
  runtime,
  onCheck,
  onInstall,
  installBlocked,
}: {
  update: UpdateState;
  /** 运行环境信息；查不到时为 null（关于页仍要能打开）。 */
  runtime: RuntimeInfo | null;
  /** 便携版无法自更新（Windows 不允许替换正在运行的 exe）。 */
  portable: boolean;
  onCheck: () => void;
  onInstall: () => void;
  installBlocked?: string;
}) {
  // 「已复制」只在本地存在两秒：它不是业务状态，没必要往上抬。
  const [copyLabel, setCopyLabel] = useState("复制");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    if (!runtime) return;
    const ok = await copyText(environmentText(runtime));
    window.clearTimeout(timer.current);
    setCopyLabel(ok ? "已复制" : "复制失败");
    timer.current = window.setTimeout(() => setCopyLabel("复制"), 2000);
  }

  return (
    <div className="mx-auto flex w-full max-w-[680px] flex-col gap-4 px-6 py-6">
      <div className="flex items-center gap-4">
        <img src={iconUrl} alt="" className="h-14 w-14 rounded-xl" />
        <div>
          <h2 className="text-[20px] font-semibold">清辞</h2>
          <div className="text-[13px] text-[var(--color-text-secondary)]">
            Qingci Craft Launcher · v{version}
          </div>
        </div>
      </div>

      <p className="text-[13px] leading-relaxed text-[var(--color-text-secondary)]">
        基于 Tauri 2 与 Rust 的轻量级 Minecraft Java 版启动器。
        版本、依赖库与 JVM 参数全部从官方清单推导，不硬编码任何版本列表。
      </p>

      <Section title="更新">
        <UpdateRow update={update} portable={portable} onCheck={onCheck} onInstall={onInstall} installBlocked={installBlocked} />
      </Section>

      <Section title="链接">
        <LinkRow href="https://github.com/luoqingciya/Qingci-Craft-Launcher">
          源代码与问题反馈
        </LinkRow>
        <LinkRow href={DOWNLOAD_URL}>
          下载最新版本
        </LinkRow>
      </Section>

      <Section title="运行环境">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="select-text break-all font-mono text-[12px] leading-relaxed text-[var(--color-text-secondary)]">
              {environment(runtime).join(" · ")}
            </div>
            {runtime && <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
              反馈问题时可附上这些信息，方便复现。
            </p>}
          </div>
          <button
            type="button"
            disabled={!runtime}
            onClick={() => void copy()}
            className="shrink-0 rounded-md disabled:opacity-50 px-2 py-1 text-[12px] text-[var(--color-text-secondary)] ring-1 ring-inset ring-[var(--color-border-subtle)] transition-colors hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-text-primary)]"
          >
            <span aria-live="polite">{copyLabel}</span>
          </button>
        </div>
      </Section>

      <Section title="许可证">
        <p className="text-[13px] leading-relaxed text-[var(--color-text-secondary)]">
          GPL-3.0，并附有 <strong className="text-[var(--color-text-primary)]">GPLv3 第 7 条附加条款</strong>：
          分发时须保留版权与许可声明；分发修改版须更换名称。
          原样分发未经修改的副本可以保留原名。
        </p>
      </Section>

      <Section title="免责声明">
        <p className="text-[13px] leading-relaxed text-[var(--color-text-secondary)]">
          本项目为非官方启动器，与 Mojang Studios、Microsoft 无任何隶属关系。
          "Minecraft" 是 Mojang Studios 的商标。本项目不分发任何游戏本体、库文件或资源文件，
          所需文件在运行时根据下载源设置获取。
        </p>
      </Section>
    </div>
  );
}

/**
 * 运行环境的一行摘要。
 *
 * WebView 版本从 UA 里取：Tauri 没有把它单独暴露出来，而排查渲染问题
 * （老 WebView2 上的 CSS/字体问题）时这一项恰恰最有用。
 */
function environment(runtime: RuntimeInfo | null): string[] {
  if (!runtime) {
    return ["运行环境读取失败"];
  }
  return [
    `v${runtime.appVersion}`,
    `${runtime.os}/${runtime.arch}`,
    `Tauri ${runtime.tauriVersion}`,
    webviewLabel(),
  ];
}

/** 从 UA 里抠出 WebView 的主版本号。 */
function webviewLabel(): string {
  const match = navigator.userAgent.match(/(?:Edg|Chrome)\/(\d+)/);
  return match ? `WebView ${match[1]}` : "WebView 未知";
}

/** 复制成适合贴进 issue 的多行文本。 */
function environmentText(runtime: RuntimeInfo): string {
  return [
    `清辞 v${runtime.appVersion}`,
    `系统：${runtime.os}/${runtime.arch}`,
    `Tauri：${runtime.tauriVersion}`,
    webviewLabel(),
  ].join("\n");
}

/**
 * 更新状态与操作。
 *
 * 状态机在 `useUpdate` 里，这里只负责把每种状态翻译成一句话和一个按钮：
 * 同一时刻只该有一个明确的下一步动作。
 */
function UpdateRow({
  update,
  portable,
  onCheck,
  onInstall,
  installBlocked,
}: {
  update: UpdateState;
  portable: boolean;
  onCheck: () => void;
  onInstall: () => void;
  installBlocked?: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <span role="status" className="min-w-0 text-[13px] text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
          {headline(update, portable)}
        </span>
        {action(update, portable, onCheck, onInstall, installBlocked)}
      </div>

      {update.kind === "available" && !portable && installBlocked && (
        <p className="text-[13px] text-[var(--color-warning)]">{installBlocked}</p>
      )}

      {update.kind === "available" && update.info.notes && (
        <p tabIndex={0} className="max-h-44 select-text overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] text-[13px] leading-relaxed text-[var(--color-text-muted)]">
          {update.info.notes}
        </p>
      )}

      {update.kind === "installing" && (
        <div
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--color-surface-hover)]"
          role="progressbar"
          aria-valuenow={update.percent > 0 ? Math.round(update.percent) : undefined}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="更新下载进度"
        >
          <div
            className="h-full rounded-full bg-[var(--color-accent)] transition-[width]"
            style={{ width: `${Math.max(2, update.percent)}%` }}
          />
        </div>
      )}

      {update.kind === "available" && portable && (
        <p className="text-[12px] text-[var(--color-text-muted)]">
          当前是便携版，无法自动替换正在运行的程序，请到 <LinkRow href={DOWNLOAD_URL}>下载页</LinkRow>{" "}
          换用新版。
        </p>
      )}

      {update.kind === "unsupported" && (
        <p className="text-[12px] text-[var(--color-text-muted)]">
          请从下载页选择适合当前系统的安装包。
        </p>
      )}

      {update.kind === "error" && (
        <p tabIndex={0} role="alert" className="max-h-32 select-text overflow-y-auto break-all text-[13px] text-[var(--color-danger)]">{update.message}</p>
      )}
    </div>
  );
}

function headline(update: UpdateState, portable: boolean): string {
  switch (update.kind) {
    case "unsupported":
      return "当前平台不支持自动更新";
    case "checking":
      return "正在检查更新…";
    case "installed":
      return "更新已安装，重新启动应用后生效";
    case "latest":
      return "已是最新版本";
    case "available":
      return portable
        ? `发现新版本 v${update.info.version}（便携版需手动替换）`
        : `发现新版本 v${update.info.version}`;
    case "installing":
      return update.percent >= 100
        ? "正在安装更新，请勿关闭启动器"
        : update.percent > 0 ? `正在下载更新 ${Math.round(update.percent)}%` : "正在下载更新…";
    case "error":
      return "更新失败";
    default:
      return "启动时会自动检查一次";
  }
}

function action(
  update: UpdateState,
  portable: boolean,
  onCheck: () => void,
  onInstall: () => void,
  installBlocked?: string,
) {
  if (update.kind === "installing" || update.kind === "installed") {
    return null;
  }
  if (update.kind === "unsupported") {
    // 给个出口而不是一个点不出结果的按钮。
    return <LinkRow href={DOWNLOAD_URL}>去下载</LinkRow>;
  }
  if (update.kind === "available") {
    return portable ? (
      <LinkRow href={DOWNLOAD_URL}>去下载</LinkRow>
    ) : (
      <button type="button" disabled={!!installBlocked} onClick={onInstall} className={BUTTON}>
        下载并安装
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onCheck}
      disabled={update.kind === "checking"}
      className={BUTTON}
    >
      {update.kind === "checking" ? "检查中…" : update.kind === "error" ? "重试" : "检查更新"}
    </button>
  );
}

const BUTTON =
  "shrink-0 rounded-lg px-3 py-1.5 text-[12px] text-[var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-border-strong)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:cursor-not-allowed disabled:opacity-50";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl bg-[var(--color-surface-raised)] p-4 ring-1 ring-inset ring-[var(--color-border-subtle)]">
      <h3 className="mb-2 text-[15px] font-semibold text-[var(--color-text-primary)]">
        {title}
      </h3>
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

/**
 * 行内链接。
 *
 * 打开逻辑抽到了 [`ExternalLink`]——登录对话框也要用它，两处各写一份
 * opener 插件调用迟早会漂移。
 */
function LinkRow({ href, children }: { href: string; children: React.ReactNode }) {
  return <ExternalLink href={href}>{children}</ExternalLink>;
}
