// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { useLayoutEffect, useRef, type KeyboardEvent, type SyntheticEvent } from "react";

/** 部分 WebView 在输入法确认文字的最后一次按键上只保留 229。 */
export function composing(event: KeyboardEvent) {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

const controls = 'input, button:not(:disabled):not([tabindex="-1"]), a[href], [tabindex="0"]';

/** 打开原生模态层，关闭时将焦点交还给入口。由调用方控制挂载和退出。 */
export function useModal(onClose: () => void, active = true) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!active || !dialog) return;
    const previous = document.activeElement;
    if (dialog.showModal) {
      dialog.showModal();
    } else {
      // jsdom 未实现 showModal 和初始聚焦。
      dialog.setAttribute("open", "");
      dialog.querySelector<HTMLElement>(controls)?.focus();
    }
    return () => {
      dialog.close?.();
      if (previous instanceof HTMLElement && previous.isConnected && document.activeElement !== previous) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [active]);

  function onKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (composing(event)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (!event.repeat) onClose();
    } else if (event.key === "Tab") {
      const nodes = event.currentTarget.querySelectorAll<HTMLElement>(controls);
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
  }

  function onCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    onClose();
  }

  return { ref, onKeyDown, onCancel };
}
