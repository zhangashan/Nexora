// 在 node 环境下为组件事件提供最小 window 实现（根 vitest 未安装 jsdom）
const listeners: Record<string, Array<(e: any) => void>> = {};
const fakeWindow: any = {
  addEventListener: (t: string, fn: any) => { (listeners[t] ||= []).push(fn); },
  removeEventListener: (t: string, fn: any) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
  dispatchEvent: (e: any) => { (listeners[e.type] || []).slice().forEach((f) => f(e)); },
};
(globalThis as any).window = fakeWindow;
(globalThis as any).MouseEvent = class { type: string; clientX: number; clientY: number; constructor(type: string, init: any = {}) { this.type = type; this.clientX = init.clientX || 0; this.clientY = init.clientY || 0; } };
import { beforeEach, describe, expect, it } from "vitest";
import React from "../../../apps/gui/node_modules/react/index.js";
import TestRenderer, { act } from "../../../apps/gui/node_modules/react-test-renderer/index.js";
import demo from "../../../fixtures/demo-project.json";

import ScreenRenderer from "../../../apps/gui/src/nexora/screen-render/ScreenRenderer.jsx";
import ScreenDesigner from "../../../apps/gui/src/nexora/designer/ScreenDesigner.jsx";
import NexoraStage from "../../../apps/gui/src/nexora/stage/NexoraStage.jsx";
import StageControls from "../../../apps/gui/src/nexora/stage/StageControls.jsx";
import DeviceLibraryModal from "../../../apps/gui/src/nexora/device-library/DeviceLibraryModal.jsx";
import * as ops from "../../../apps/gui/src/nexora/designer/page-ops.js";
import {
  dispatchPatch, getProjectState, openModal, setActivePage, setSelection,
} from "../../../apps/gui/src/nexora/core/index.js";
import { applyActions } from "../../../apps/gui/src/nexora/core/patch.js";

const clone = (v: unknown) => JSON.parse(JSON.stringify(v));
const byTestId = (root: any, id: string) => root.findAll((n: any) => n.props && n.props["data-testid"] === id && typeof n.type === "string");
const one = (root: any, id: string) => {
  const all = byTestId(root, id);
  expect(all.length, id).toBeGreaterThan(0);
  return all[0];
};
const mount = (Comp: any, props: any = {}) => {
  let r: any;
  act(() => { r = TestRenderer.create(React.createElement(Comp, props)); });
  return r;
};
const state = () => getProjectState();
const pages = () => state().project.ui.pages;
const activePage = () => pages().find((p: any) => p.id === state().activePageId);

beforeEach(() => {
  // 重置共享 store：回到示例项目
  const cur = state().project;
  if (cur !== demo) {
    // 通过重新加载无法直接完成，这里用补丁恢复页面集合
  }
  setSelection([]);
});

describe("page-ops（纯逻辑）", () => {
  it("新建/复制/删除页面生成合法动作并可被补丁执行器应用", () => {
    const p: any = clone(demo);
    const add = ops.buildAddPageActions(p);
    const p2: any = applyActions(p, add.actions);
    expect(p2.ui.pages.length).toBe(p.ui.pages.length + 1);
    const dup = ops.buildDuplicatePageActions(p2, "page_main");
    const p3: any = applyActions(p2, dup.actions);
    const copy = p3.ui.pages.find((x: any) => x.id === dup.pageId);
    const src = p3.ui.pages.find((x: any) => x.id === "page_main");
    expect(copy.widgets.length).toBe(src.widgets.length);
    expect(copy.widgets.map((w: any) => w.id)).not.toEqual(src.widgets.map((w: any) => w.id));
    expect(copy.widgets.every((w: any) => w.pageId === copy.id)).toBe(true);
    const del = ops.buildDeletePageActions(p3, dup.pageId);
    const p4: any = applyActions(p3, del.actions);
    expect(p4.ui.pages.some((x: any) => x.id === dup.pageId)).toBe(false);
    const single: any = clone(demo);
    single.ui.pages = [single.ui.pages[0]];
    expect(ops.buildDeletePageActions(single, single.ui.pages[0].id)).toBeNull();
  });

  it("移动控件按逻辑像素取整并限制在屏幕内", () => {
    const page: any = (demo as any).ui.pages[0];
    const w = page.widgets[0];
    const a = ops.buildMoveWidgetActions(w, 30.4, 40.6, page);
    expect(a[0].patch).toEqual({ x: 30, y: 41 });
    const b = ops.buildMoveWidgetActions(w, -50, 9999, page);
    expect(b[0].patch).toEqual({ x: 0, y: page.height - w.height });
  });

  it("属性修改拆分到几何 / style / props", () => {
    const w: any = (demo as any).ui.pages[0].widgets.find((x: any) => x.type === "bar");
    expect(ops.buildUpdateWidgetActions(w, "x", "12")[0].patch).toEqual({ x: 12 });
    expect(ops.buildUpdateWidgetActions(w, "width", "0")[0].patch).toEqual({ width: 1 });
    expect(ops.buildUpdateWidgetActions(w, "backgroundColor", "#FF0000")[0].patch.style.backgroundColor).toBe("#FF0000");
    expect(ops.buildUpdateWidgetActions(w, "value", "42")[0].patch.props.value).toBe(42);
    expect(ops.buildUpdateWidgetActions(w, "value", "abc")).toEqual([]);
  });

  it("四类控件默认定义", () => {
    const page: any = (demo as any).ui.pages[0];
    for (const t of ["label", "button", "rect", "bar"]) {
      const w = ops.createWidget(t, page);
      expect(w.type).toBe(t);
      expect(w.x).toBeGreaterThanOrEqual(0);
      expect(w.x + w.width).toBeLessThanOrEqual(page.width);
    }
  });
});

describe("ScreenRenderer", () => {
  const page: any = (demo as any).ui.pages[0];
  it("按 240×320 逻辑像素渲染并按 scale 缩放", () => {
    const r = mount(ScreenRenderer, { page, scale: 1.5, mode: "design" });
    const root = one(r.root, "screen-render-root");
    expect(root.props.style.width).toBe(360);
    expect(root.props.style.height).toBe(480);
    const screen = one(r.root, "screen-render-screen");
    expect(screen.props.style.width).toBe(240);
    expect(screen.props.style.transform).toBe("scale(1.5)");
  });

  it("渲染文本、按钮、进度条与矩形", () => {
    const p = clone(page);
    p.widgets.push({ ...ops.createWidget("rect", p), id: "widget_rect_test" });
    const r = mount(ScreenRenderer, { page: p, mode: "design" });
    const json = JSON.stringify(r.toJSON());
    expect(json).toContain("电机控制面板");
    expect(json).toContain("启动电机");
    expect(one(r.root, "screen-render-widget-widget_rect_test").props["data-widget-type"]).toBe("rect");
    const bar = one(r.root, "screen-render-widget-widget_bar_speed");
    const fill = bar.findAll((n: any) => n.props && n.props["data-bar-ratio"] !== undefined)[0];
    expect(fill.props["data-bar-ratio"]).toBeCloseTo(0.4);
  });

  it("运行时变量值覆盖绑定属性", () => {
    const r = mount(ScreenRenderer, { page, mode: "run", values: { var_motor_speed: 3000 } });
    const bar = one(r.root, "screen-render-widget-widget_bar_speed");
    const fill = bar.findAll((n: any) => n.props && n.props["data-bar-ratio"] !== undefined)[0];
    expect(fill.props["data-bar-ratio"]).toBe(1);
  });
});

describe("ScreenDesigner", () => {
  it("页面新建、复制、切换、删除", () => {
    setActivePage("page_main");
    const r = mount(ScreenDesigner);
    const before = pages().length;
    act(() => one(r.root, "designer-page-add").props.onClick());
    expect(pages().length).toBe(before + 1);
    const added = state().activePageId;
    expect(added).not.toBe("page_main");
    act(() => one(r.root, "designer-page-duplicate").props.onClick());
    expect(pages().length).toBe(before + 2);
    const dupId = state().activePageId;
    act(() => one(r.root, "designer-page-thumb-page_main").props.onClick({ currentTarget: { getAttribute: () => "page_main" } }));
    expect(state().activePageId).toBe("page_main");
    expect(one(r.root, "designer-page-thumb-page_main").props["data-active"]).toBe("true");
    act(() => one(r.root, "designer-page-thumb-" + dupId).props.onClick({ currentTarget: { getAttribute: () => dupId } }));
    act(() => one(r.root, "designer-page-delete").props.onClick());
    expect(pages().some((p: any) => p.id === dupId)).toBe(false);
    act(() => one(r.root, "designer-page-thumb-" + added).props.onClick({ currentTarget: { getAttribute: () => added } }));
    act(() => one(r.root, "designer-page-delete").props.onClick());
    expect(pages().length).toBe(before);
    expect(state().activePageId).toBe("page_main");
  });

  it("添加四类控件、选中、修改属性、拖动与删除", () => {
    setActivePage("page_main");
    const r = mount(ScreenDesigner);
    for (const t of ["label", "button", "rect", "bar"]) {
      const n = activePage().widgets.length;
      act(() => one(r.root, "designer-add-" + t).props.onClick({ currentTarget: { getAttribute: () => t } }));
      expect(activePage().widgets.length).toBe(n + 1);
      const id = state().selectedWidgetIds[0];
      const w = activePage().widgets.find((x: any) => x.id === id);
      expect(w.type).toBe(t);
      expect(one(r.root, "designer-selection-outline")).toBeTruthy();
    }
    // 当前选中进度条：修改值与位置
    const id = state().selectedWidgetIds[0];
    act(() => one(r.root, "designer-prop-value").props.onBlur());
    const commit = (testId: string, value: string) => {
      const input = one(r.root, testId);
      act(() => input.props.onChange({ target: { value } }));
      act(() => one(r.root, testId).props.onBlur());
    };
    commit("designer-prop-value", "80");
    commit("designer-prop-x", "16");
    let w = activePage().widgets.find((x: any) => x.id === id);
    expect(w.props.value).toBe(80);
    expect(w.x).toBe(16);

    // 拖动：逻辑像素位移 = 屏幕位移 / 缩放
    const hit = one(r.root, "designer-widget-hit-" + id);
    const y0 = w.y;
    act(() => hit.props.onMouseDown({
      stopPropagation() {}, preventDefault() {}, clientX: 100, clientY: 100,
      currentTarget: { getAttribute: () => id },
    }));
    act(() => { window.dispatchEvent(new MouseEvent("mouseup", { clientX: 120, clientY: 130 })); });
    w = activePage().widgets.find((x: any) => x.id === id);
    expect(w.x).toBe(36);
    expect(w.y).toBe(y0 + 30);

    const count = activePage().widgets.length;
    act(() => one(r.root, "designer-widget-delete").props.onClick());
    expect(activePage().widgets.length).toBe(count - 1);
    expect(state().selectedWidgetIds).toEqual([]);
  });

  it("修改通过补丁写入，可撤销", () => {
    const r = mount(ScreenDesigner);
    const n = pages().length;
    act(() => one(r.root, "designer-page-add").props.onClick());
    expect(pages().length).toBe(n + 1);
    expect(state().canUndo).toBe(true);
  });
});

describe("NexoraStage", () => {
  it("显示与设计器相同的当前页，且不依赖 vm", () => {
    setActivePage("page_main");
    const r = mount(NexoraStage, {});
    const stage = one(r.root, "stage-nexora-stage");
    expect(stage.props["data-page-id"]).toBe("page_main");
    const renderer = r.root.findAll((n: any) => n.props && n.props["data-testid"] === "screen-render-root")[0];
    expect(renderer.props["data-mode"]).toBe("run");
    const d = mount(ScreenDesigner);
    act(() => one(d.root, "designer-page-add").props.onClick());
    const newId = state().activePageId;
    expect(one(r.root, "stage-nexora-stage").props["data-page-id"]).toBe(newId);
    const c = mount(StageControls, {});
    expect(JSON.stringify(c.toJSON())).toContain(activePage().name);
    // 清理
    act(() => one(d.root, "designer-page-delete").props.onClick());
    setActivePage("page_main");
  });
});

describe("DeviceLibraryModal", () => {
  it("关闭时不渲染；打开后只显示屏幕卡片且默认选中 ST7789", () => {
    const closed = mount(DeviceLibraryModal, {});
    expect(closed.toJSON()).toBeNull();
    act(() => openModal("deviceLibrary"));
    const r = mount(DeviceLibraryModal, {});
    const cards = r.root.findAll((n: any) => typeof n.type === "string" && n.props["data-profile-id"]);
    expect(cards.length).toBe(4);
    expect(one(r.root, "device-library-card-st7789").props["data-selected"]).toBe("true");
    const text = JSON.stringify(r.toJSON());
    for (const bad of ["micro:bit", "LEGO", "Micro"]) expect(text).not.toContain(bad);
    act(() => one(r.root, "device-library-card-ssd1306").props.onClick({ currentTarget: { getAttribute: () => "disp_ssd1306_128x64_i2c_0_96in" } }));
    expect(one(r.root, "device-library-card-ssd1306").props["data-selected"]).toBe("true");
    act(() => one(r.root, "device-library-confirm").props.onClick());
    expect(state().project.hardware.display.driverIc).toBe("SSD1306");
    expect(state().project.hardware.display.interface).toBe("I2C");
    const again = mount(DeviceLibraryModal, {});
    expect(again.toJSON()).toBeNull();
    // 还原
    dispatchPatch([{ type: "hardware.update_display", patch: { profileId: "disp_st7789_240x320_spi_2in", driverIc: "ST7789", interface: "SPI", colorFormat: "RGB565", width: 240, height: 320 } }]);
  });
});
