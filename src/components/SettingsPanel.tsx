import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { open } from "@tauri-apps/plugin-dialog";

import {
  testDownloadSources,
  type DownloadSource,
  type JavaOption,
  type SettingsInput,
  type SettingsView,
  type SourceTestResult,
} from "../api";
import { ExternalLink } from "./ExternalLink";

/** 表单草稿。内存用字符串保存，才能表示「留空 = 官方默认」。 */
interface Draft {
  gameDir: string | null;
  playerName: string;
  memory: string;
  javaPath: string;
  downloadSource: DownloadSource;
  installerProxy: string;
}

/**
 * 内存滑块的步长。
 *
 * 256 MB 足够细（1024 / 2048 / 6144 都落得上去），又不会滑出 3847 这种值——
 * 堆内存调成那种数没有任何好处，只会让人怀疑自己手滑了。
 */
const MEMORY_STEP = 256;

/** 取消「跟随官方默认」时滑块的起点。2 GB 是绝大多数版本的合理下限。 */
const MEMORY_FALLBACK = 2048;

// gameDir 是本次运行生效的目录，可能是临时回退路径。编辑时只读实例保存的配置。
function configuredDir(settings: SettingsView): string | null {
  if (!settings.isCustom) {
    return null;
  }
  return settings.instances.find((item) => item.active)?.gameDir ?? settings.gameDir;
}

function toDraft(settings: SettingsView): Draft {
  return {
    gameDir: configuredDir(settings),
    playerName: settings.playerName,
    memory: settings.memoryMb === null ? "" : String(settings.memoryMb),
    javaPath: settings.javaPath ?? "",
    downloadSource: settings.downloadSource,
    installerProxy: settings.installerProxy ?? "",
  };
}

/**
 * 设置面板。
 *
 * 采用「编辑草稿 → 保存」而不是每次改动立刻落盘：内存与 Java 这类字段
 * 边打字边保存会产生一堆中间态（输入 "4" 的瞬间就被当成 4 MB 写进配置）。
 */
export function SettingsPanel({
  settings,
  javaOptions,
  saving,
  instanceLocked = false,
  error,
  onSave,
  onDirtyChange,
  onRefreshJava,
  onSwitchInstance,
  onCreateInstance,
  onRenameInstance,
  onDeleteInstance,
  embedded = false,
}: {
  settings: SettingsView;
  javaOptions: JavaOption[];
  saving: boolean;
  instanceLocked?: boolean;
  error: string | null;
  onSave: (input: SettingsInput) => void;
  onDirtyChange?: (dirty: boolean) => void;
  onRefreshJava: () => void;
  onSwitchInstance: (name: string) => void;
  onCreateInstance: (name: string) => void;
  onRenameInstance: (from: string, to: string) => void;
  /** 移除实例；第二个参数为真时连游戏目录一起删。 */
  onDeleteInstance: (name: string, deleteFiles: boolean) => void;
  /** 放在抽屉等已有容器里时去掉自身的卡片外框，避免卡片套卡片。 */
  embedded?: boolean;
}) {
  const [draft, setDraft] = useState<Draft>(() => toDraft(settings));
  const [baseline, setBaseline] = useState<SettingsView>(settings);
  const [localError, setLocalError] = useState<string | null>(null);
  const [cancelled, setCancelled] = useState<"gameDir" | "javaPath" | null>(null);
  // 实例的新建与重命名是即时生效的（不像上面那些字段要等「保存」），
  // 所以各自的输入放在本地状态里。
  const [newInstance, setNewInstance] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  // 移除是不可逆的（可能连目录一起删），所以走两步：先问，再选「仅移除」还是「连文件夹」。
  const [confirmingDelete, setConfirmingDelete] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const [submitted, setSubmitted] = useState(false);
  const original = toDraft(baseline);
  const edits = Object.entries(draft).filter(([key, value]) => original[key as keyof Draft] !== value);
  const dirty = edits.length > 0;
  const directoryPending = instanceLocked && draft.gameDir !== original.gameDir;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // 版本等外部数据刷新时只覆盖未编辑的字段。保存成功后使用后端规范化的值。
  if (submitted && error) setSubmitted(false);
  if (baseline !== settings) {
    setBaseline(settings);
    if (baseline.activeInstance !== settings.activeInstance) {
      resetDraft();
      setNewInstance("");
      setRenaming(null);
      setConfirmingDelete(null);
    } else if (submitted && !error) {
      resetDraft();
    } else {
      setDraft({ ...toDraft(settings), ...Object.fromEntries(edits) });
      if (renaming && !settings.instances.some((instance) => instance.name === renaming)) setRenaming(null);
    }
  }

  const [minMemory, maxMemory] = settings.memoryRange;

  // 滑块没法表达「不指定」，所以用一个复选框承载「跟随官方默认」。
  // 未指定时滑块停在 2 GB——只是显示位置，不代表已保存的值。
  const memoryDefault = draft.memory === "";
  const memoryValue = memoryDefault ? MEMORY_FALLBACK : Number(draft.memory);

  function resetDraft() {
    setSubmitted(false);
    setDraft(toDraft(settings));
    setLocalError(null);
    setCancelled(null);
  }

  function createInstance() {
    const name = newInstance.trim();
    if (name) onCreateInstance(name);
  }

  function renameInstance() {
    const name = renameValue.trim();
    if (renaming && name && name !== renaming) onRenameInstance(renaming, name);
  }

  function handleNameKey(event: KeyboardEvent<HTMLInputElement>, action: "rename" | "create") {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      if (action === "rename") renameInstance();
      else createInstance();
    } else if (event.key === "Escape") {
      if (action === "rename") setRenaming(null);
      else setNewInstance("");
    }
  }

  function submit() {
    setLocalError(null);

    const trimmedMemory = draft.memory.trim();
    let memoryMb: number | null = null;
    if (trimmedMemory !== "") {
      const parsed = Number(trimmedMemory);
      if (!Number.isInteger(parsed)) {
        setLocalError("内存必须是整数（MB）");
        return;
      }
      if (parsed < minMemory || parsed > maxMemory) {
        setLocalError(`内存必须在 ${minMemory}–${maxMemory} MB 之间`);
        return;
      }
      memoryMb = parsed;
    }

    if (draft.playerName.trim() === "") {
      setLocalError("玩家名不能为空");
      return;
    }

    setSubmitted(true);
    onSave({
      gameDir: draft.gameDir?.trim() || null,
      playerName: draft.playerName.trim(),
      memoryMb,
      javaPath: draft.javaPath.trim() === "" ? null : draft.javaPath.trim(),
      downloadSource: draft.downloadSource === "auto" ? null : draft.downloadSource,
      installerProxy: draft.installerProxy.trim() === "" ? null : draft.installerProxy.trim(),
    });
  }

  async function pickPath(field: "gameDir" | "javaPath") {
    const directory = field === "gameDir";
    const label = directory ? "游戏目录" : " Java 可执行文件";
    setLocalError(null);
    setCancelled(null);
    try {
      // Linux / macOS 的 bin/java 没有扩展名，不能只显示 .exe。
      const picked = await open({ directory, multiple: false, title: `选择${label}` });
      if (typeof picked === "string") {
        setDraft((current) => ({ ...current, [field]: picked }));
      } else {
        setCancelled(field);
      }
    } catch (reason) {
      setLocalError(`无法选择${label}：${String(reason)}`);
    }
  }

  const message = localError ?? error ?? (directoryPending ? "实例正在使用中，结束后再保存目录更改" : null);
  const fields = useRef<HTMLFieldSetElement>(null);
  // 用户可能正在窗口下沿打字，保存条出现时要让焦点仍在可见区域内。
  useLayoutEffect(() => {
    const active = document.activeElement;
    if ((dirty || message) && active instanceof HTMLElement && fields.current?.contains(active)) {
      active.scrollIntoView?.({ block: "nearest" });
    }
  }, [dirty, message]);

  return (
    <section
      className={
        embedded
          ? ""
          : "rounded-lg border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
      }
    >
      {!embedded && <h2 className="mb-3 text-[16px] font-semibold">设置</h2>}

      <fieldset
        ref={fields}
        disabled={saving}
        onChangeCapture={() => {
          setLocalError(null);
          setCancelled(null);
        }}
        className="grid min-w-0 grid-cols-1 gap-y-3 text-[13px] [&_:is(input,button,select,a)]:scroll-mb-24"
      >
        <GroupHeading
          title="实例"
          hint={instanceLocked
            ? "实例正在使用中，暂时无法更改实例或游戏目录"
            : dirty ? "请先保存或撤销更改，再管理实例" : "每个实例都有独立的游戏目录"}
        />
        <fieldset disabled={instanceLocked || dirty} className="min-w-0">
          {/* 用发丝环代替 border：外面已经有一层卡片，再套一层粗边框是重复的视觉分隔。 */}
          <ul className="divide-y divide-[var(--color-border-subtle)] rounded-lg bg-[var(--color-surface)] ring-1 ring-inset ring-[var(--color-border-subtle)]">
            {settings.instances.map((instance) => (
              <li key={instance.name} className="flex items-center gap-2 px-2.5 py-2">
                {renaming === instance.name ? (
                  <>
                    <input
                      autoFocus
                      value={renameValue}
                      onKeyDown={(event) => handleNameKey(event, "rename")}
                      onChange={(event) => setRenameValue(event.target.value)}
                      aria-label="重命名后的实例名"
                      spellCheck={false}
                      className="min-w-0 flex-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2 py-1 text-[13px]"
                    />
                    <button
                      type="button"
                      onClick={renameInstance}
                      disabled={!renameValue.trim() || renameValue.trim() === instance.name}
                      className="shrink-0 rounded px-2 py-1 text-[12px] text-[var(--color-accent-text)] hover:bg-[var(--color-accent-soft)] disabled:opacity-40"
                    >
                      确定
                    </button>
                    <button
                      type="button"
                      onClick={() => setRenaming(null)}
                      className="shrink-0 rounded px-2 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]"
                    >
                      取消
                    </button>
                  </>
                ) : confirmingDelete === instance.name ? (
                  <>
                    <span className="min-w-0 flex-1 break-all text-[13px] leading-snug text-[var(--color-text-secondary)]">
                      移除「{instance.name}」？
                      <span title={instance.gameDir} className="mt-0.5 block truncate font-mono text-[12px] text-[var(--color-text-muted)]">
                        {instance.gameDir}
                      </span>
                      {instance.canDeleteFiles ? (
                        <span className="mt-1 block text-[12px] text-[var(--color-danger)]">删除文件夹会清除存档和模组，无法恢复。</span>
                      ) : (
                        <span className="mt-1 block text-[12px]">
                          仅允许删除启动器创建的独立目录，此处将保留全部文件。
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        onDeleteInstance(instance.name, false);
                        setConfirmingDelete(null);
                      }}
                      disabled={saving}
                      title="只从列表移除，游戏目录与存档保留"
                      className="shrink-0 rounded px-2 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
                    >
                      仅移除
                    </button>
                    {instance.canDeleteFiles && (
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteInstance(instance.name, true);
                          setConfirmingDelete(null);
                        }}
                        disabled={saving}
                        title="从列表移除，并删除上面这个文件夹（含存档、模组，不可恢复）"
                        className="shrink-0 rounded px-2 py-1 text-[12px] font-medium text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10 disabled:opacity-40"
                      >
                        连文件夹删除
                      </button>
                    )}
                    <button
                      type="button"
                      autoFocus
                      onClick={() => setConfirmingDelete(null)}
                      className="shrink-0 rounded px-2 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]"
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      title={instance.name}
                      onClick={() => onSwitchInstance(instance.name)}
                      disabled={instance.active || saving}
                      className="min-w-0 flex-1 text-left disabled:cursor-default"
                    >
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] text-[var(--color-text-primary)]">
                          {instance.name}
                        </span>
                        {instance.active && (
                          <span className="shrink-0 rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-[11px] text-[var(--color-accent-text)]">
                            当前
                          </span>
                        )}
                      </span>
                      <span title={instance.gameDir} className="mt-0.5 block truncate font-mono text-[12px] text-[var(--color-text-muted)]">
                        {instance.gameDir}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmingDelete(null);
                        setRenaming(instance.name);
                        setRenameValue(instance.name);
                      }}
                      disabled={saving}
                      className="shrink-0 rounded px-2 py-1 text-[12px] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)] disabled:opacity-40"
                    >
                      重命名
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRenaming(null);
                        setConfirmingDelete(instance.name);
                      }}
                      disabled={saving || settings.instances.length <= 1}
                      title={
                        settings.instances.length <= 1
                          ? "至少要保留一个实例"
                          : instance.canDeleteFiles ? "选择是否同时删除文件夹" : "仅从列表移除，保留全部文件"
                      }
                      className="shrink-0 rounded px-2 py-1 text-[12px] text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10 disabled:opacity-30"
                    >
                      移除
                    </button>
                  </>
                )}
              </li>
            ))}
          </ul>

          <div className="mt-2 flex gap-2">
            <input
              value={newInstance}
              onKeyDown={(event) => handleNameKey(event, "create")}
              onChange={(event) => setNewInstance(event.target.value)}
              placeholder="新实例名，如「整合包」"
              aria-label="新实例名"
              spellCheck={false}
              className="min-w-0 flex-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-2 text-[13px]"
            />
            <button
              type="button"
              onClick={createInstance}
              disabled={saving || newInstance.trim() === ""}
              className="shrink-0 rounded border border-[var(--color-border-subtle)] px-3 py-1.5 hover:bg-[var(--color-accent-soft)] disabled:opacity-40"
            >
              新建
            </button>
          </div>
          <p className="mt-1 text-[12px] text-[var(--color-text-muted)]">
            新实例默认保存在 <span className="font-mono">instances/&lt;名字&gt;</span>，创建后可更改目录。
          </p>
        </fieldset>

        <GroupHeading title="存储位置" hint="版本、模组、存档都在这里" />
        {/* 游戏目录 */}
        <fieldset disabled={instanceLocked} className="min-w-0">
          <label htmlFor="game-dir" className="flex items-center gap-2 text-[var(--color-text-secondary)]">
            游戏目录
            {draft.gameDir && (
              <span className="rounded bg-[var(--color-accent-soft)] px-1.5 py-0.5 text-[11px] text-[var(--color-accent-text)]">
                自定义
              </span>
            )}
          </label>
          <div className="mt-1 flex gap-2">
            <input
              id="game-dir"
              title={draft.gameDir ?? settings.defaultGameDir}
              value={draft.gameDir ?? settings.defaultGameDir}
              onChange={(event) => setDraft((c) => ({ ...c, gameDir: event.target.value }))}
              spellCheck={false}
              className="min-w-0 flex-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-2 font-mono text-[13px]"
            />
            <button
              type="button"
              onClick={() => void pickPath("gameDir")}
              className="shrink-0 rounded border border-[var(--color-border-subtle)] px-3 py-1.5 hover:bg-[var(--color-accent-soft)]"
            >
              更改…
            </button>
            <button
              type="button"
              onClick={() => {
                setCancelled(null);
                setLocalError(null);
                setDraft((c) => ({ ...c, gameDir: null }));
              }}
              className="shrink-0 rounded border border-[var(--color-border-subtle)] px-3 py-1.5 hover:bg-[var(--color-accent-soft)]"
            >
              恢复默认
            </button>
          </div>
          {cancelled === "gameDir" && <p role="status" className="mt-1 text-[12px] text-[var(--color-text-secondary)]">已取消选择，游戏目录未变更。</p>}
          {settings.fallbackReason && (
            <p className="mt-2 break-all text-[13px] text-[var(--color-warning)]">{settings.fallbackReason}</p>
          )}
        </fieldset>

        <GroupHeading title="账户与内存" hint="离线账户名与 JVM 堆上限" />
        {/* 玩家名 */}
        <div>
          <label
            htmlFor="player-name"
            className="text-[var(--color-text-secondary)]"
          >
            离线玩家名
          </label>
          <input
            id="player-name"
            aria-invalid={!!localError && !draft.playerName.trim()}
            value={draft.playerName}
            onChange={(event) => setDraft((c) => ({ ...c, playerName: event.target.value }))}
            className="mt-1 w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-2 text-[13px]"
          />
        </div>

        {/* 内存 */}
        <div className="min-w-0">
          <div className="flex items-baseline justify-between gap-3">
            <label htmlFor="memory" className="text-[var(--color-text-secondary)]">
              最大内存
            </label>
            {/*
              滑块没法表达「不指定」，而「不指定」是有意义的：这时用的是版本自带的
              `arguments.default-user-jvm`（26.3 是 -Xms2G -Xmx4G）。用一个复选框
              显式表达，比在滑块左端塞一个「0 = 默认」的隐藏约定清楚。
              放在标题行而不是刻度之间——夹在两个数字中间会被当成刻度标注。
            */}
            <label className="flex cursor-pointer items-center gap-1.5 text-[12px] text-[var(--color-text-secondary)]">
              <input
                type="checkbox"
                checked={memoryDefault}
                onChange={(event) =>
                  setDraft((c) => ({
                    ...c,
                    memory: event.target.checked ? "" : String(MEMORY_FALLBACK),
                  }))
                }
              />
              跟随官方默认
            </label>
            <span className="ml-auto font-mono text-[13px] tabular-nums">
              {memoryDefault ? "官方默认" : `${memoryValue} MB`}
            </span>
          </div>
          <input
            id="memory"
            aria-valuetext={memoryDefault ? "官方默认" : `${memoryValue} MB`}
            type="range"
            min={minMemory}
            max={maxMemory}
            step={MEMORY_STEP}
            value={memoryValue}
            disabled={memoryDefault}
            onChange={(event) => setDraft((c) => ({ ...c, memory: event.target.value }))}
            className="memory-range mt-2 w-full"
          />
          <div className="mt-1 flex items-center justify-between text-[11px] tabular-nums text-[var(--color-text-muted)]">
            <span>{minMemory} MB</span>
            <span>{maxMemory} MB</span>
          </div>
        </div>

        <GroupHeading title="下载" hint="适用于游戏文件和部分加载器资源，不影响微软登录和 Modrinth" />
        <div className="min-w-0">
          <DownloadSourcePicker
            source={draft.downloadSource}
            onChange={(downloadSource) => setDraft((current) => ({ ...current, downloadSource }))}
          />
          <div className="mt-3">
            <label
              htmlFor="installer-proxy"
              className="text-[var(--color-text-secondary)]"
            >
              安装器代理
            </label>
            <input
              id="installer-proxy"
              value={draft.installerProxy}
              onChange={(event) =>
                setDraft((c) => ({ ...c, installerProxy: event.target.value }))
              }
              placeholder="例如 127.0.0.1:10808，留空则直连"
              className="mt-1 w-full rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-2 text-[13px]"
            />
            <p className="mt-1.5 text-[12px] text-[var(--color-text-muted)]">
              通常留空。仅在旧版 Forge（1.12.2 及更早）安装器需要代理时填写，不影响下载源。
            </p>
          </div>
        </div>

        <GroupHeading title="Java" hint="用于启动游戏和安装 Forge / NeoForge" />
        {/* Java */}
        <div className="min-w-0">
          <label htmlFor="java" className="text-[var(--color-text-secondary)]">
            Java 运行时
          </label>
          <div className="mt-1 flex gap-2">
            <select
              id="java"
              title={draft.javaPath || undefined}
              value={draft.javaPath}
              onChange={(event) => setDraft((c) => ({ ...c, javaPath: event.target.value }))}
              className="min-w-0 flex-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-2 text-[13px]"
            >
              <option value="">自动选择（按版本要求）</option>
              {draft.javaPath && !javaOptions.some((option) => option.path === draft.javaPath) && (
                <option value={draft.javaPath}>手动指定 — {draft.javaPath}</option>
              )}
              {javaOptions.map((option) => (
                <option key={option.path} value={option.path}>
                  {option.version}（{option.source}）— {option.path}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={onRefreshJava}
              className="shrink-0 rounded border border-[var(--color-border-subtle)] px-3 py-1.5 hover:bg-[var(--color-accent-soft)]"
            >
              重新探测
            </button>
            <button
              type="button"
              aria-label="浏览 Java 可执行文件"
              onClick={() => void pickPath("javaPath")}
              className="shrink-0 rounded border border-[var(--color-border-subtle)] px-3 py-1.5 hover:bg-[var(--color-accent-soft)]"
            >
              浏览…
            </button>
          </div>
          {cancelled === "javaPath" && <p role="status" className="mt-1 text-[12px] text-[var(--color-text-secondary)]">已取消选择，Java 运行时未变更。</p>}
        </div>
      </fieldset>

      <div
        className={`${dirty || message ? "sticky bottom-0 z-10" : ""} ${embedded ? "-mx-5 px-5" : "-mx-4 px-4"} mt-4 flex items-center gap-2 border-t border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] pt-3 pb-2 text-[13px]`}
      >
        {message ? (
          <p tabIndex={0} role="alert" className="max-h-16 min-w-0 flex-1 select-text overflow-y-auto break-all text-[var(--color-danger)]">
            {message}
          </p>
        ) : (
          <span className="flex-1 text-[var(--color-text-secondary)]">
            {dirty && !saving && <span role="status">有未保存的更改</span>}
          </span>
        )}
        <div className="flex shrink-0 gap-2">
          <button
            type="button"
            onClick={resetDraft}
            disabled={!dirty || saving}
            className="rounded border border-[var(--color-border-subtle)] px-3.5 py-2 text-[13px] hover:bg-[var(--color-accent-soft)] disabled:opacity-40"
          >
            撤销
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!dirty || saving || directoryPending}
            className="rounded bg-[var(--color-accent)] px-3.5 py-2 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-40"
          >
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>
    </section>
  );
}

/** 只有用户主动点击才访问两个源，结果只供参考，不能覆盖手动选择。 */
function DownloadSourcePicker({
  source,
  onChange,
}: {
  source: DownloadSource;
  onChange: (source: DownloadSource) => void;
}) {
  const [testing, setTesting] = useState(false);
  const [results, setResults] = useState<SourceTestResult[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function testSources() {
    setTesting(true);
    setResults([]);
    setError(null);
    try {
      setResults(await testDownloadSources());
    } catch (cause: unknown) {
      setError(String(cause));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div>
      <label htmlFor="download-source" className="text-[var(--color-text-secondary)]">
        下载源
      </label>
      <div className="mt-1 flex gap-2">
        <select
          id="download-source"
          value={source}
          onChange={(event) => onChange(event.target.value as DownloadSource)}
          className="min-w-0 flex-1 rounded border border-[var(--color-border-subtle)] bg-[var(--color-surface)] px-2.5 py-2"
        >
          <option value="auto">自动选择（推荐）</option>
          <option value="official">仅官方</option>
          <option value="bmclapi">BMCLAPI 镜像优先</option>
        </select>
        <button
          type="button"
          onClick={() => void testSources()}
          disabled={testing}
          aria-describedby="source-test-hint"
          className="shrink-0 rounded border border-[var(--color-border-subtle)] px-3 py-1.5 hover:bg-[var(--color-accent-soft)] disabled:opacity-40"
        >
          {testing ? "测试中…" : "测试下载源"}
        </button>
      </div>
      <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--color-text-secondary)]">
        {source === "official" ? (
          "下载时始终使用官方源，连接失败也不会切换到镜像。"
        ) : (
          <>
            {source === "auto" ? "先用官方源，下载失败时尝试 " : "优先使用 "}
            <ExternalLink href="https://bmclapidoc.bangbang93.com/">BMCLAPI</ExternalLink>
            {source === "auto" ? " 镜像。切换成功后，同类文件会暂时优先用镜像。" : " 镜像，镜像不可用时改用官方源。"}
          </>
        )}
      </p>
      <p id="source-test-hint" className="mt-1 text-[12px] text-[var(--color-text-muted)]">
        点击测试会分别从官方和 BMCLAPI 读取版本清单。耗时仅供参考，不会更改下载源。
      </p>
      <div aria-live="polite" className="text-[12px]">
        {error && <p className="mt-1 break-all text-[var(--color-danger)]">测试失败：{error}</p>}
        {results.map((result) => (
          <p key={result.source} className="mt-1 break-all text-[var(--color-text-secondary)]">
            {result.source === "official" ? "官方" : "BMCLAPI"} ·{" "}
            {result.error === null ? (
              <span className="tabular-nums">{result.elapsedMs} ms</span>
            ) : (
              <span className="text-[var(--color-danger)]">连接失败：{result.error}</span>
            )}
          </p>
        ))}
      </div>
    </div>
  );
}

function GroupHeading({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mt-3 flex items-baseline gap-2.5 border-t border-[var(--color-border-subtle)] pt-3 first:mt-0 first:border-0 first:pt-0">
      <h3 className="shrink-0 text-[15px] font-semibold text-[var(--color-text-primary)]">{title}</h3>
      {hint && <span className="text-[12px] leading-relaxed text-[var(--color-text-secondary)]">{hint}</span>}
    </div>
  );
}
