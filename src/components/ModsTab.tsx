// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useCallback, useEffect, useRef, useState } from "react";

import {
  checkModUpdates,
  installMod,
  listModCategories,
  listMods,
  modDependencies,
  removeMod,
  searchMods,
  updateMod,
  type UpdateReport,
  type InstalledMod,
  type LoaderKind,
  type ModDependency,
  type ModCategory,
  type ModHit,
  type ModUpdate,
} from "../api";

/**
 * 模组页：从 Modrinth 搜索、安装、卸载。
 *
 * 自己持有数据而不是由 `App` 传入：模组是独立的一块功能，
 * 它的状态（查询、结果、安装中）与启动流程无关，放上去只会让 App 更臃肿。
 */

/** 按下载量降序。 */
const byDownloads = (a: ModHit, b: ModHit): number => b.downloads - a.downloads;

/** 排序方式。相关度是 Modrinth 的原始顺序，下载量是按热度重排。 */
const SORTS: { id: "relevance" | "downloads"; label: string }[] = [
  { id: "relevance", label: "相关度" },
  { id: "downloads", label: "下载量" },
];

const NO_UPDATES: UpdateReport = { updates: [], incompatible: [], failed: [] };

type FileOperation = { kind: "update" | "install" | "remove"; id: string };

export function ModsTab({
  version,
  loader,
  instance,
  locked = false,
  onBusyChange,
}: {
  version: string | null;
  /** Modrinth 按种类筛选，显示名称与版本号沿用启动页的文案。原版为 null。 */
  loader: { kind: LoaderKind; label: string } | null;
  /** 当前实例名：切换实例后「已安装」必须重新读，否则会显示上一个实例的模组。 */
  instance: string;
  locked?: boolean;
  onBusyChange?: (busy: boolean) => void;
}) {
  const [query, setQuery] = useState("");
  const [categories, setCategories] = useState<ModCategory[]>([]);
  const [selectedCategories, setSelectedCategories] = useState<string[]>([]);
  // 中文输入会被换成英文关键词，把实际用的词显示出来，避免「我明明搜的是钠」的困惑。
  const [resolvedQuery, setResolvedQuery] = useState<string | null>(null);
  const [results, setResults] = useState<ModHit[]>([]);
  const [files, setFiles] = useState<InstalledMod[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const installed = files ?? [];
  const [searching, setSearching] = useState(false);
  const [operation, setOperation] = useState<FileOperation | { kind: "check" } | null>(null);
  const blocked = locked || !files || operation !== null;
  // 删除是两步的：先点「删除」进入待确认，再点「确认删除」才真的动文件。
  const [confirming, setConfirming] = useState<string | null>(null);
  const [{ updates, incompatible, failed }, setReport] = useState(NO_UPDATES);
  // 搜索与已装分成两页：挤在一页里，谁都不够用。
  const [view, setView] = useState<"search" | "installed">("search");
  // 分类默认只显示常用的几个，其余收进「更多」。
  const [showAllCategories, setShowAllCategories] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const [sort, setSort] = useState<"relevance" | "downloads">("relevance");
  // 依赖是「点开才查」的：每个项目要一次 version 请求，塞进搜索会拖慢列表。
  // 查过的结果留在 map 里，收起再展开不必重查。
  const [depsOpen, setDepsOpen] = useState<string | null>(null);
  const [depsLoading, setDepsLoading] = useState<string | null>(null);
  const [deps, setDeps] = useState<Record<string, ModDependency[]>>({});

  const depsRequest = useRef(0);
  const modLoader = loader?.kind ?? "";
  const manualCount = installed.filter((item) => !item.projectId).length;
  const updatesByName = new Map(updates.map((item) => [item.fileName, item]));
  const incompatibleNames = new Set(incompatible.map((item) => item.fileName));
  const failedNames = new Set(failed);
  // 后端在清单里记了「文件名 → Modrinth 项目 id」，据此判断搜索结果装没装过。
  // 手动扔进 mods/ 的 jar 没有项目 id，就不参与判断。
  const installedIds = new Set(
    installed.flatMap((item) => (item.projectId ? [item.projectId] : [])),
  );
  // 用副本 + sort 而不是 `toSorted`：后者是 ES2023，macOS 12 上的 Safari 15 没有，
  // 而项目支持 macOS 12+。tsconfig 的 target 也是 ES2022。
  // oxlint-disable-next-line unicorn/no-array-sort
  const sortedResults = sort === "downloads" ? [...results].sort(byDownloads) : results;

  const listRequest = useRef(0);
  const refreshInstalled = useCallback(() => {
    const request = ++listRequest.current;
    return listMods().then(
      (list) => {
        if (listRequest.current === request) {
          setFiles(list);
          setListError(null);
        }
      },
      (cause: unknown) => {
        if (listRequest.current === request) {
          setFiles(null);
          setListError(String(cause));
        }
      }
    );
  }, []);

  // 分类请求失败时，保留关键词搜索。
  useEffect(() => {
    let cancelled = false;
    listModCategories()
      .then((list) => {
        if (!cancelled) {
          setCategories(list);
        }
      })
      .catch(() => {
        // 拉不到分类就不显示筛选条，不影响搜索。
        if (!cancelled) {
          setCategories([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (instance) {
      void refreshInstalled();
    }
  }, [instance, refreshInstalled]);

  async function checkUpdates() {
    if (!version || blocked || installedIds.size === 0) {
      return;
    }
    setOperation({ kind: "check" });
    onBusyChange?.(true);
    setConfirming(null);
    setReport(NO_UPDATES);
    setError(null);
    setNotice(null);
    try {
      const found = await checkModUpdates(version, modLoader);
      setReport(found);
      if (found.updates.length > 0) {
        setNotice(`${found.updates.length} 个模组有新版本`);
      } else if (found.incompatible.length === 0 && found.failed.length === 0) {
        setNotice(manualCount ? "有 Modrinth 来源的模组均为最新版本" : "所有模组都是最新版本");
      }
    } catch (cause: unknown) {
      setError(String(cause));
    } finally {
      setOperation(null);
      onBusyChange?.(false);
    }
  }

  // 写入时仍能搜索和浏览，但检查、更新、安装和删除不能交错进行。
  async function changeFiles(action: FileOperation, run: () => Promise<string>) {
    if (blocked) {
      return;
    }
    setOperation(action);
    onBusyChange?.(true);
    setError(null);
    setNotice(null);
    // 文件变化后依赖的「已装」状态也会变化，包括尚未返回的请求。
    depsRequest.current++;
    setDepsOpen(null);
    setDepsLoading(null);
    setDeps({});
    try {
      setNotice(await run());
    } catch (cause: unknown) {
      setError(String(cause));
    } finally {
      // 即使中途失败，也可能已经装了一部分依赖。旧检查结果不能再用。
      setReport(NO_UPDATES);
      setConfirming(null);
      await refreshInstalled();
      setOperation(null);
      onBusyChange?.(false);
    }
  }

  function applyUpdate(update: ModUpdate) {
    if (!version) {
      return;
    }
    return changeFiles({ kind: "update", id: update.fileName }, async () => {
      await updateMod(update.projectId, update.fileName, version, modLoader);
      return `已更新到 ${update.latestVersion}`;
    });
  }

  function toggleCategory(id: string) {
    setSelectedCategories((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id]
    );
  }

  async function submit() {
    // 只选分类、不输关键词也是有效搜索（按类别浏览）。
    if (searching || !version || (!query.trim() && selectedCategories.length === 0)) {
      return;
    }
    setSearching(true);
    setResolvedQuery(null);
    setError(null);
    setNotice(null);
    try {
      const outcome = await searchMods(
        query.trim(),
        version,
        modLoader,
        selectedCategories
      );
      setResults(outcome.hits);
      setResolvedQuery(outcome.query === query.trim() ? null : outcome.query);
      setSearched(true);
    } catch (cause: unknown) {
      // 清掉旧结果：失败时还挂着上一次的列表，会被当成这次的搜索结果。
      // `searched` 一起置真，让下面的空态让位给错误信息（不能显示「没有找到」）。
      setResults([]);
      setSearched(true);
      setError(String(cause));
    } finally {
      setSearching(false);
    }
  }

  /**
   * 展开/收起依赖。
   *
   * 依赖是信息性的——安装时会自动装齐，所以这里只回答「会带上什么」，不做拦截。
   * 查过一次就缓存，收起再展开不重复请求。
   */
  async function toggleDeps(hit: ModHit) {
    const request = ++depsRequest.current;
    if (depsOpen === hit.projectId) {
      setDepsOpen(null);
      return;
    }
    setDepsOpen(hit.projectId);
    if (deps[hit.projectId] || !version) {
      setDepsLoading(null);
      return;
    }

    setDepsLoading(hit.projectId);
    try {
      const list = await modDependencies(hit.projectId, version, modLoader);
      if (request === depsRequest.current) {
        setDeps((current) => ({ ...current, [hit.projectId]: list }));
      }
    } catch (cause: unknown) {
      if (request === depsRequest.current) {
        setDepsOpen(null);
        setError(String(cause));
      }
    } finally {
      if (request === depsRequest.current) {
        setDepsLoading(null);
      }
    }
  }

  function install(hit: ModHit) {
    if (!version || installedIds.has(hit.projectId)) {
      return;
    }
    return changeFiles({ kind: "install", id: hit.projectId }, async () => {
      const paths = await installMod(hit.projectId, version, modLoader);
      return paths.length > 1
        ? `已安装 ${paths.length} 个文件（含依赖）`
        : `已安装到 ${paths[0] ?? "mods/"}`;
    });
  }

  function remove(filename: string) {
    return changeFiles({ kind: "remove", id: filename }, async () => {
      await removeMod(filename);
      return `已删除 ${filename}`;
    });
  }

  // 没选版本时搜索框点了也没反应；原版则装了不会被加载。两种情况都先讲清楚。
  if (!version || !loader) {
    return (
      <div className="mx-auto w-full max-w-[720px] px-6 py-10">
        <h2 className="text-[15px] font-medium">模组</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-[var(--color-text-secondary)]">
          {version
            ? "当前是原版，模组不会被加载。请先在「启动」页选择加载器。"
            : "先选择一个版本，再选择加载器。"}
        </p>
      </div>
    );
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-[760px] flex-col gap-4 px-6 py-6">
      <div>
        <h2 className="text-[15px] font-medium">模组</h2>
        <p className="mt-1 text-[12px] text-[var(--color-text-secondary)]">
          为 {version} · {loader.label} 搜索 Modrinth 上的模组
        </p>
      </div>

      <div role="tablist" aria-label="模组视图" className="flex gap-1 border-b border-[var(--color-border-subtle)]">
        <SubTab active={view === "search"} onClick={() => setView("search")}>
          搜索
        </SubTab>
        <SubTab active={view === "installed"} onClick={() => setView("installed")}>
          已安装 {files ? installed.length : "—"}
          {updates.length > 0 && (
            <span className="ml-1.5 rounded bg-[var(--color-warning)]/15 px-1.5 py-0.5 text-[10px] text-[var(--color-warning)]">
              {updates.length} 可更新
            </span>
          )}
        </SubTab>
      </div>

      {/* 消息放在两页之外：检查更新的结果、删除失败的原因，在哪个页都要能看到。 */}
      {locked && (
        <p className="text-[12px] text-[var(--color-text-muted)]">实例正在使用中，可浏览模组，稍后再安装或更新。</p>
      )}
      {listError && (
        <p className="break-all text-[12px] text-[var(--color-danger)]">
          已装模组读取失败：{listError}
          <button type="button" className="ml-2 underline" onClick={() => {
            setListError(null);
            void refreshInstalled();
          }}>重试</button>
        </p>
      )}
      {notice && <p className="text-[12px] text-[var(--color-success)]">{notice}</p>}
      {error && <p className="text-[12px] text-[var(--color-danger)]">{error}</p>}

      {view === "search" && (
        <>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索模组，如 sodium / 钠（也可只点下面的分类）"
          spellCheck={false}
          className="min-w-0 flex-1 rounded-xl bg-[var(--color-surface-raised)] px-3.5 py-2.5 text-[13px] ring-1 ring-inset ring-[var(--color-border-subtle)] outline-none placeholder:text-[var(--color-text-muted)] focus:ring-[var(--color-accent)]"
        />
        <button
          type="submit"
          disabled={searching || (!query.trim() && selectedCategories.length === 0)}
          className="rounded-xl bg-[var(--color-accent)] px-5 text-[13px] font-medium text-white transition-colors hover:bg-[var(--color-accent-strong)] disabled:opacity-40"
        >
          {searching ? "搜索中…" : "搜索"}
        </button>
      </form>

      {categories.length > 0 && (
        <div
          className="flex gap-1.5 overflow-x-auto pb-0.5"
          role="group"
          aria-label="按分类筛选"
        >
          {(showAllCategories ? categories : categories.slice(0, 8)).map((category) => {
            const active = selectedCategories.includes(category.id);
            return (
              <button
                key={category.id}
                type="button"
                aria-pressed={active}
                onClick={() => toggleCategory(category.id)}
                className={`shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[12px] transition-colors ${
                  active
                    ? "bg-[var(--color-accent-soft)] text-[var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-accent)]"
                    : "text-[var(--color-text-secondary)] ring-1 ring-inset ring-[var(--color-border-subtle)] hover:bg-[var(--color-surface-hover)]"
                }`}
              >
                {category.label}
              </button>
            );
          })}

          {categories.length > 8 && (
            <button
              type="button"
              onClick={() => setShowAllCategories((current) => !current)}
              className="shrink-0 whitespace-nowrap rounded-full px-3 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]"
            >
              {showAllCategories ? "收起" : `更多 ${categories.length - 8}`}
            </button>
          )}
        </div>
      )}

      {resolvedQuery && (
        <p className="text-[11px] text-[var(--color-text-muted)]">
          已按 <span className="font-mono">{resolvedQuery}</span> 搜索（Modrinth 只索引英文）
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {searched && results.length === 0 && !searching && !error && (
          <p className="py-6 text-[13px] text-[var(--color-text-muted)]">
            没有找到适配该版本的模组。
          </p>
        )}

        {searched && results.length > 0 && (
          <div className="flex items-center justify-between gap-2 pb-1">
            <span className="text-[11px] text-[var(--color-text-muted)]">
              <span className="tabular-nums">{results.length}</span> 个结果 · 适配{" "}
              <span className="font-mono">{version}</span> ·{" "}
              {loader.label}
            </span>
            <div role="group" aria-label="排序" className="flex items-center gap-0.5">
              {SORTS.map((item) => {
                const active = sort === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setSort(item.id)}
                    className={`rounded-md px-2 py-0.5 text-[11px] transition-colors ${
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
          </div>
        )}

        <ul className="flex flex-col gap-2">
          {sortedResults.map((hit) => (
            <li
              key={hit.projectId}
              className="flex items-start gap-3 rounded-xl bg-[var(--color-surface-raised)] p-3.5 ring-1 ring-inset ring-[var(--color-border-subtle)]"
            >
              <ModIcon url={hit.iconUrl} title={hit.title} />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                  <span className="truncate text-[14px] font-medium">
                    {hit.zhName ?? hit.title}
                  </span>
                  {hit.zhName && (
                    <span className="shrink-0 truncate text-[12px] text-[var(--color-text-muted)]">
                      {hit.title}
                    </span>
                  )}
                  <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">
                    {hit.author}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">
                  {hit.description}
                </p>
                <p className="mt-1 flex items-center gap-3 text-[11px] text-[var(--color-text-muted)]">
                  <span className="tabular-nums">{formatDownloads(hit.downloads)} 次下载</span>
                  {/* 描述保持英文：机翻长文本的术语质量不稳，不如让用户看原页 */}
                  <button
                    type="button"
                    onClick={() => void openModrinthPage(hit.slug)}
                    className="text-[var(--color-accent-text)] hover:underline"
                  >
                    在 Modrinth 查看
                  </button>
                  <button
                    type="button"
                    aria-expanded={depsOpen === hit.projectId}
                    disabled={operation !== null && operation.kind !== "check"}
                    onClick={() => void toggleDeps(hit)}
                    className="text-[var(--color-text-secondary)] transition-colors hover:text-[var(--color-accent-text)] hover:underline"
                  >
                    {depsOpen === hit.projectId ? "收起依赖" : "依赖"}
                  </button>
                </p>

                {depsOpen === hit.projectId && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                    {depsLoading === hit.projectId ? (
                      <span className="text-[var(--color-text-muted)]">读取依赖…</span>
                    ) : (deps[hit.projectId] ?? []).length === 0 ? (
                      <span className="text-[var(--color-text-muted)]">没有必需依赖</span>
                    ) : (
                      <>
                        <span className="text-[var(--color-text-muted)]">安装时会一并装：</span>
                        {(deps[hit.projectId] ?? []).map((dep) => (
                          <span
                            key={dep.projectId}
                            className={`rounded px-1.5 py-0.5 ${
                              dep.installed
                                ? "bg-[var(--color-accent-soft)] text-[var(--color-accent-text)]"
                                : "bg-[var(--color-surface-hover)] text-[var(--color-text-secondary)]"
                            }`}
                          >
                            {dep.title ?? dep.projectId}
                            {dep.installed && " · 已装"}
                          </span>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => void install(hit)}
                disabled={blocked || installedIds.has(hit.projectId)}
                className="h-9 shrink-0 rounded-lg px-3.5 text-[12px] text-[var(--color-text-primary)] ring-1 ring-inset ring-[var(--color-border-strong)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
              >
                {operation?.kind === "install" && operation.id === hit.projectId
                  ? "安装中…"
                  : installedIds.has(hit.projectId)
                    ? "已安装"
                    : "安装"}
              </button>
            </li>
          ))}
        </ul>
      </div>

        </>
      )}

      {view === "installed" && (
      <section className="flex min-h-0 flex-1 flex-col rounded-xl bg-[var(--color-surface-raised)] p-3.5 ring-1 ring-inset ring-[var(--color-border-subtle)]">
        <div className="flex shrink-0 items-center justify-between gap-2">
          <h3 className="text-[12px] uppercase tracking-wider text-[var(--color-text-muted)]">
            {files ? `已安装 ${installed.length} 个` : listError ? "未能读取列表" : "正在读取…"}
          </h3>
          <button
            type="button"
            onClick={() => void checkUpdates()}
            disabled={blocked || installedIds.size === 0}
            className="shrink-0 rounded-md px-2 py-1 text-[11px] text-[var(--color-accent-text)] hover:bg-[var(--color-accent-soft)] disabled:opacity-40"
          >
            {operation?.kind === "check" ? "检查中…" : "检查更新"}
          </button>
        </div>

        {manualCount > 0 && (
          <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">
            {manualCount} 个模组没有 Modrinth 来源，无法检查更新。
          </p>
        )}
        {failed.length > 0 && (
          <p role="alert" className="mt-2 text-[12px] text-[var(--color-warning)]">
            {failed.length} 个模组检查失败，暂时无法判断是否有更新，请稍后重试。
          </p>
        )}
        {/*
          不兼容单独一块、用警告色：它和「有新版本」不是一回事——
          更新点一下就好，这个得用户自己换版本或换模组。
        */}
        {incompatible.length > 0 && (
          <div className="mt-2 rounded-lg bg-[var(--color-warning)]/10 p-2.5 ring-1 ring-inset ring-[var(--color-warning)]/30">
            <p className="text-[12px] font-medium text-[var(--color-warning)]">
              {incompatible.length} 个模组不适配 {version} · {loader.label}
            </p>
            <p className="mt-1 max-h-14 overflow-y-auto break-all font-mono text-[11px] leading-relaxed text-[var(--color-text-secondary)]">
              {incompatible.map((item) => item.fileName).join("、")}
            </p>
            <p className="mt-1 text-[11px] leading-relaxed text-[var(--color-text-muted)]">
              Modrinth 未列出匹配当前游戏版本和加载器的文件。请核对模组要求，再决定是否更换。
            </p>
          </div>
        )}
        {!files ? null : installed.length === 0 ? (
          <p className="mt-2 text-[12px] text-[var(--color-text-muted)]">
            还没有安装任何模组。
          </p>
        ) : (
          <ul className="mt-2 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
            {installed.map((item) => {
              const name = item.fileName;
              const update = updatesByName.get(name);
              return (
              <li key={name} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[12px] text-[var(--color-text-secondary)]">
                  {name}
                </span>

                {/* 单行也标一下：不用回头翻上面那块汇总也知道是哪一个。 */}
                {!item.projectId && (
                  <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">无来源</span>
                )}
                {failedNames.has(name) && (
                  <span className="shrink-0 text-[11px] text-[var(--color-warning)]">检查失败</span>
                )}
                {incompatibleNames.has(name) && (
                  <span className="shrink-0 rounded bg-[var(--color-warning)]/15 px-1.5 py-0.5 text-[10px] text-[var(--color-warning)]">
                    不适配
                  </span>
                )}

                {update && (
                  <>
                    <span className="shrink-0 text-[11px] text-[var(--color-warning)]">
                      {update.currentVersion} → {update.latestVersion}
                    </span>
                    <button
                      type="button"
                      onClick={() => void applyUpdate(update)}
                      disabled={blocked}
                      className="shrink-0 rounded-md px-2 py-1 text-[11px] text-[var(--color-accent-text)] ring-1 ring-inset ring-[var(--color-accent)]/40 hover:bg-[var(--color-accent-soft)] disabled:opacity-40"
                    >
                      {operation?.kind === "update" && operation.id === name ? "更新中…" : "更新"}
                    </button>
                  </>
                )}

                {confirming === name ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void remove(name)}
                      disabled={blocked}
                      className="shrink-0 rounded-md px-2 py-1 text-[11px] text-[var(--color-danger)] ring-1 ring-inset ring-[var(--color-danger)]/40 hover:bg-[var(--color-danger)]/10 disabled:opacity-40"
                    >
                      {operation?.kind === "remove" && operation.id === name ? "删除中…" : "确认删除"}
                    </button>
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => setConfirming(null)}
                      className="shrink-0 rounded-md px-2 py-1 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)]"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={() => setConfirming(name)}
                    className="shrink-0 rounded-md px-2 py-1 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-hover)] hover:text-[var(--color-danger)]"
                  >
                    删除
                  </button>
                )}
              </li>
              );
            })}
          </ul>
        )}
      </section>
      )}
    </div>
  );
}


/** 在系统浏览器里打开 Modrinth 项目页。浏览器预览页里退回 window.open。 */
async function openModrinthPage(slug: string): Promise<void> {
  const url = `https://modrinth.com/mod/${slug}`;
  try {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } catch {
    window.open(url, "_blank", "noreferrer");
  }
}

/** 模组图标。没有图标时用标题首字占位，避免行高塌陷。 */
function ModIcon({ url, title }: { url: string | null; title: string }) {
  const [failed, setFailed] = useState(false);

  if (!url || failed) {
    return (
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--color-surface-hover)] text-[15px] text-[var(--color-text-muted)]">
        {title.trim().charAt(0) || "?"}
      </span>
    );
  }

  return (
    <img
      src={url}
      alt=""
      loading="lazy"
      onError={() => setFailed(true)}
      className="h-10 w-10 shrink-0 rounded-lg object-cover"
    />
  );
}

/** 下载量：一万以上用「万」，避免一长串数字。 */
export function formatDownloads(count: number): string {
  if (count >= 100_000_000) {
    return `${(count / 100_000_000).toFixed(1)} 亿`;
  }
  if (count >= 10_000) {
    return `${(count / 10_000).toFixed(1)} 万`;
  }
  return String(count);
}

/** 模组页内部的子标签（搜索 / 已安装）。 */
function SubTab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      onClick={onClick}
      className={`-mb-px flex items-center border-b-2 px-3 py-2 text-[13px] transition-colors ${
        active
          ? "border-[var(--color-accent)] text-[var(--color-text-primary)]"
          : "border-transparent text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]"
      }`}
    >
      {children}
    </button>
  );
}
