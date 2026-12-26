// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PickerDialog, type PickerItem } from "./PickerDialog";

function items(count: number): PickerItem[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `26.${count - index}`,
    label: `26.${count - index}`,
    meta: "2026-09-15",
  }));
}

const FEW: PickerItem[] = [
  { id: "26.3", label: "26.3", meta: "2026-09-15" },
  { id: "26.4-snapshot-1", label: "26.4-snapshot-1", meta: "2026-10-22", badge: "快照" },
];

function renderPicker(overrides: Partial<Parameters<typeof PickerDialog>[0]> = {}) {
  const props = {
    title: "选择版本",
    placeholder: "搜索",
    items: FEW,
    selectedId: null as string | null,
    onPick: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  };
  const { rerender, unmount } = render(<PickerDialog {...props} />);
  return {
    ...props,
    update: (next: Partial<typeof props>) => rerender(<PickerDialog {...props} {...next} />),
    unmount,
  };
}

describe("PickerDialog", () => {
  it("输入即过滤，且不区分大小写", async () => {
    renderPicker();

    await userEvent.type(screen.getByRole("textbox"), "SNAPSHOT");

    expect(screen.getByText("26.4-snapshot-1")).toBeInTheDocument();
    expect(screen.queryByText("26.3")).not.toBeInTheDocument();
  });

  it("点击选项即回传 id", async () => {
    const props = renderPicker();

    await userEvent.click(screen.getByText("26.3"));

    expect(props.onPick).toHaveBeenCalledWith("26.3");
  });

  it("↑↓ 移动高亮，Enter 选中当前项", async () => {
    const props = renderPicker();

    const input = screen.getByRole("textbox");
    await userEvent.type(input, "{ArrowDown}{Enter}");

    // 第一项是 26.3，按下 ↓ 后应选中第二项。
    expect(props.onPick).toHaveBeenCalledWith("26.4-snapshot-1");
  });

  it("Tab 在弹窗内循环，从关闭按钮按 Esc 退出后焦点回到入口", async () => {
    render(<button type="button">打开选择器</button>);
    const opener = screen.getByRole("button");
    opener.focus();
    const { onClose, unmount } = renderPicker();
    const input = screen.getByRole("textbox", { name: "搜索" });
    const close = screen.getByRole("button", { name: "关闭" });

    expect(input).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(input).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
    unmount();
    expect(opener).toHaveFocus();
  });

  it("输入法选词和长按回车不会误选版本或退出", async () => {
    const { onClose, onPick } = renderPicker({ selectedId: FEW[1].id });
    const input = screen.getByRole("textbox");
    const first = screen.getByRole("button", { name: /26\.3/ });
    for (const key of ["ArrowDown", "Enter", "Escape"]) {
      fireEvent.keyDown(input, { key, isComposing: true });
    }
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(input, { key: "Enter", repeat: true });
    expect(onClose).not.toHaveBeenCalled();
    expect(onPick).not.toHaveBeenCalled();
    expect(input).toHaveAttribute("aria-activedescendant", first.id);
    expect(screen.getByRole("button", { current: true })).toHaveTextContent(FEW[1].id);
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(FEW[0].id);
  });

  it("点击面板内容保持打开，点击背景只关闭一次", async () => {
    const { onClose } = renderPicker();
    await userEvent.click(screen.getByRole("heading"));
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("dialog"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("无匹配时给出提示，而不是空白", async () => {
    renderPicker();

    await userEvent.type(screen.getByRole("textbox"), "zzz");

    expect(screen.getByText("没有匹配项")).toBeInTheDocument();
  });

  it("项数过多时只渲染前 60 项并提示继续输入", () => {
    // 九百多个版本全渲染会让打开选择器明显卡顿；这里验证截断确实生效。
    renderPicker({ items: items(120) });

    expect(screen.getByText("120 项")).toBeInTheDocument();
    expect(screen.getByText(/还有 60 项未显示/)).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /26\./ })).toHaveLength(60);
  });

  it("标出当前已选项", () => {
    renderPicker({ selectedId: "26.3" });

    expect(screen.getByText("已选")).toBeInTheDocument();
  });

  it("显示类型标签", () => {
    renderPicker();

    expect(screen.getByText("快照")).toBeInTheDocument();
  });
});

describe("PickerDialog 的读取状态", () => {
  it("读取期间按方向键不会丢失高亮，加载后可直接回车确认", async () => {
    const { onPick, update } = renderPicker({ items: [], busy: true });
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onPick).not.toHaveBeenCalled();
    update({ items: FEW, busy: false });
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(FEW[0].id);
  });

  it("高亮项随列表缩短消失时回到首项", async () => {
    const { onPick, update } = renderPicker();
    await userEvent.keyboard("{ArrowDown}");
    update({ items: FEW.slice(0, 1) });
    await userEvent.keyboard("{Enter}");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(FEW[0].id);
  });

  it("读取中不显示「0 项」，也不下「没有可用」的结论", () => {
    // 真实故障：列表还在拉（或已失败）时，界面同时显示「正在读取…」和
    // 「0 项 / 没有可用的 NeoForge 加载器」，看起来像上游不支持这个版本。
    renderPicker({ items: [], busy: true, emptyHint: "26.2 没有可用的加载器" });

    expect(screen.getByText("读取中")).toBeInTheDocument();
    expect(screen.getByText("正在读取…")).toBeInTheDocument();
    expect(screen.queryByText("26.2 没有可用的加载器")).not.toBeInTheDocument();
    expect(screen.queryByText("0 项")).not.toBeInTheDocument();
  });

  it("失败时显示原因与重试，而不是「没有可用」", async () => {
    const onRetry = vi.fn();
    renderPicker({
      items: [],
      error: "获取 NeoForge 列表失败：网络错误",
      onRetry,
      emptyHint: "26.2 没有可用的加载器",
    });

    expect(screen.getByText(/获取 NeoForge 列表失败/)).toBeInTheDocument();
    expect(screen.queryByText("26.2 没有可用的加载器")).not.toBeInTheDocument();
    expect(screen.queryByText("0 项")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox")).toHaveFocus();
  });
});
