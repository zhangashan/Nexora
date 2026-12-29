import type { EventBinding, NexoraProject, UiWidget, UiWidgetStyle } from "@nexora/core-model";
import { imageAssetSymbol } from "./assetsAndDebugEmitter.js";
import { handlerSymbol, uiSymbol } from "./normalize.js";
import { emitComponentManifest } from "./toolchainLock.js";
import { escapeCString, hexColorToRgb24, MappedCodeBuilder, toBool, toNumber, type EmittedFile } from "./utils.js";

const CREATE: Record<string, string> = {
  label: "lv_label_create",
  button: "lv_button_create",
  image: "lv_image_create",
  icon: "lv_image_create",
  image_button: "lv_imagebutton_create",
  led: "lv_led_create",
  switch: "lv_switch_create",
  checkbox: "lv_checkbox_create",
  radio: "lv_checkbox_create",
  slider: "lv_slider_create",
  bar: "lv_bar_create",
  arc: "lv_arc_create",
  gauge: "lv_arc_create",
  dropdown: "lv_dropdown_create",
  textarea: "lv_textarea_create",
  spinbox: "lv_spinbox_create",
  table: "lv_table_create",
  chart: "lv_chart_create",
  spinner: "lv_spinner_create",
};

const EVENT_MAP: Record<string, string> = {
  onClick: "LV_EVENT_CLICKED",
  onPressed: "LV_EVENT_PRESSED",
  onReleased: "LV_EVENT_RELEASED",
  onLongPress: "LV_EVENT_LONG_PRESSED",
  onValueChanged: "LV_EVENT_VALUE_CHANGED",
  onCheckedChanged: "LV_EVENT_VALUE_CHANGED",
  onPageLoad: "LV_EVENT_SCREEN_LOADED",
  onPageEnter: "LV_EVENT_SCREEN_LOADED",
  onPageExit: "LV_EVENT_SCREEN_UNLOADED",
  // 旧生成器曾使用的别名
  onPress: "LV_EVENT_PRESSED",
  onRelease: "LV_EVENT_RELEASED",
  onValueChange: "LV_EVENT_VALUE_CHANGED",
};

export function lvglEventEnum(eventType: string): string | undefined {
  return EVENT_MAP[eventType];
}

function isUiEvent(ev: EventBinding): boolean {
  return ev.enabled && (ev.sourceKind === "widget" || ev.sourceKind === "page") && lvglEventEnum(ev.eventType) !== undefined;
}

export function resolveWidgetStyle(project: NexoraProject, w: UiWidget): UiWidgetStyle {
  const shared = w.styleId ? project.ui.styles?.find((s) => s.id === w.styleId)?.style : undefined;
  return { ...shared, ...w.style };
}

/** 就近选择 LVGL 内置 Montserrat 字号（8–48，步长 2）。 */
export function montserratSize(size: unknown): number | undefined {
  const n = toNumber(size, 0);
  if (n <= 0) return undefined;
  return Math.max(8, Math.min(48, Math.round(n / 2) * 2));
}


const CJK_RE = /[\u4E00-\u9FFF\u3000-\u303F\uFF00-\uFFEF]/;

export function hasCjkText(project: NexoraProject): boolean {
  for (const page of project.ui.pages) {
    for (const w of page.widgets) {
      const p = w.props as Record<string, unknown>;
      for (const k of ["text", "placeholder", "title"]) {
        if (typeof p[k] === "string" && CJK_RE.test(p[k] as string)) return true;
      }
      if (Array.isArray(p.options)) {
        for (const opt of p.options) {
          if (typeof opt === "string" && CJK_RE.test(opt)) return true;
        }
      }
    }
  }
  return false;
}

export function collectFontSizes(project: NexoraProject): number[] {
  const set = new Set<number>();
  for (const p of project.ui.pages) for (const w of p.widgets) {
    const s = montserratSize(resolveWidgetStyle(project, w).fontSize);
    if (s) set.add(s);
  }
  return [...set].sort((a, b) => a - b);
}

const int = (v: unknown, d = 0) => Math.round(toNumber(v, d));
const q = (s: string) => '"' + escapeCString(s) + '"';

/** 父控件必须先于子控件创建。 */
function orderWidgets(widgets: UiWidget[]): UiWidget[] {
  const sorted = [...widgets].sort((a, b) => a.zIndex - b.zIndex);
  const ids = new Set<string>(sorted.map((w) => w.id));
  const done = new Set<string>();
  const out: UiWidget[] = [];
  let pending = sorted;
  while (pending.length) {
    const next = pending.filter((w) => {
      if (w.parentId && ids.has(w.parentId) && !done.has(w.parentId)) return true;
      done.add(w.id);
      out.push(w);
      return false;
    });
    if (next.length === pending.length) { out.push(...next); break; }
    pending = next;
  }
  return out;
}

export function emitUiComponent(project: NexoraProject): EmittedFile[] {
  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_ui.c"',
    '    INCLUDE_DIRS "include"',
    "    REQUIRES nexora_assets",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_ui/include/nexora_ui.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.raw('#pragma once\n#include <stdbool.h>\n#include <stdint.h>\n#include "lvgl.h"\n\n#ifdef __cplusplus\nextern "C" {\n#endif\n');
  hb.line("");
  const syms: string[] = [];
  for (const page of project.ui.pages) {
    syms.push(uiSymbol(page.id));
    for (const w of page.widgets) {
      syms.push(uiSymbol(w.id));
      if (w.type === "button") syms.push(uiSymbol(w.id) + "_label");
    }
  }
  for (const s of syms) hb.line("extern lv_obj_t *" + s + ";");
  hb.line("");
  hb.line("void nexora_ui_init(void);");
  hb.raw(UI_API);
  hb.raw('\n#ifdef __cplusplus\n}\n#endif');
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_ui/nexora_ui.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_ui.h"');
  sb.line('#include "nexora_assets.h"');
  sb.line("#include <stddef.h>");
  sb.line("");
  const uiEvents = project.logic.events.filter(isUiEvent);
  for (const ev of uiEvents) sb.line("extern void " + handlerSymbol(ev.id) + "(lv_event_t *e) __attribute__((weak));");
  sb.line("");
  for (const s of syms) sb.line("lv_obj_t *" + s + " = NULL;");
  sb.line("");

  const bindEvents = (kind: string, id: string, sym: string) => {
    for (const ev of uiEvents) {
      if (ev.sourceKind !== kind || ev.sourceId !== id) continue;
      const h = handlerSymbol(ev.id);
      sb.line("    if (" + h + " != NULL) lv_obj_add_event_cb(" + sym + ", " + h + ", " + lvglEventEnum(ev.eventType) + ", NULL);");
    }
  };

  const entryPage = project.ui.pages.find((p) => p.isEntryPage) ?? project.ui.pages[0] ?? null;
  sb.line("void nexora_ui_init(void) {");
  const L = (s: string) => sb.line("    " + s + ";");
  for (const page of project.ui.pages) {
    const pageSym = uiSymbol(page.id);
    sb.block({ pageId: page.id, symbol: pageSym }, () => {
      L(pageSym + " = lv_obj_create(NULL)");
      L("lv_obj_set_style_bg_color(" + pageSym + ", lv_color_hex(" + hexColorToRgb24(page.backgroundColor, "0x0F172A") + "), LV_PART_MAIN)");
      L("lv_obj_set_style_bg_opa(" + pageSym + ", LV_OPA_COVER, LV_PART_MAIN)");
    });
    const ids = new Set<string>(page.widgets.map((w) => w.id));
    const created = new Set<string>();
    for (const widget of orderWidgets(page.widgets)) {
      const w = uiSymbol(widget.id);
      const parent = widget.parentId && ids.has(widget.parentId) && created.has(widget.parentId) ? uiSymbol(widget.parentId) : pageSym;
      created.add(widget.id);
      const st = resolveWidgetStyle(project, widget);
      const pr = widget.props ?? {};
      const call = (fn: string, ...args: (string | number)[]) => L(fn + "(" + [w, ...args].join(", ") + ")");

      sb.block({ pageId: page.id, widgetId: widget.id, symbol: w }, () => {
        L(w + " = " + (CREATE[widget.type] ?? "lv_obj_create") + "(" + parent + ")");
        call("lv_obj_set_pos", int(widget.x), int(widget.y));
        call("lv_obj_set_size", int(widget.width), int(widget.height));
        if (widget.type === "list") call("lv_obj_set_flex_flow", "LV_FLEX_FLOW_COLUMN");

        if (st.backgroundColor && widget.type !== "led") {
          const part = widget.type === "bar" || widget.type === "slider" ? "LV_PART_INDICATOR" : "LV_PART_MAIN";
          const o = st.backgroundOpacity;
          const opa = o === undefined ? "LV_OPA_COVER" : String(Math.max(0, Math.min(255, Math.round(o <= 1 ? o * 255 : o))));
          if (widget.type === "arc" || widget.type === "gauge") {
            call("lv_obj_set_style_arc_color", "lv_color_hex(" + hexColorToRgb24(st.backgroundColor) + ")", "LV_PART_INDICATOR");
          } else {
            call("lv_obj_set_style_bg_color", "lv_color_hex(" + hexColorToRgb24(st.backgroundColor) + ")", part);
            call("lv_obj_set_style_bg_opa", opa, part);
          }
        }
        if (st.textColor) call("lv_obj_set_style_text_color", "lv_color_hex(" + hexColorToRgb24(st.textColor) + ")", "LV_PART_MAIN");
        if (st.borderRadius !== undefined) call("lv_obj_set_style_radius", int(st.borderRadius), "LV_PART_MAIN");
        else if (widget.type === "circle") call("lv_obj_set_style_radius", "LV_RADIUS_CIRCLE", "LV_PART_MAIN");
        if (st.borderWidth !== undefined) call("lv_obj_set_style_border_width", int(st.borderWidth), "LV_PART_MAIN");
        if (st.borderColor) call("lv_obj_set_style_border_color", "lv_color_hex(" + hexColorToRgb24(st.borderColor) + ")", "LV_PART_MAIN");
        if (st.padding !== undefined) call("lv_obj_set_style_pad_all", int(st.padding), "LV_PART_MAIN");
        const wProps = (widget.props ?? {}) as Record<string, unknown>;
        const widgetHasCjk =
          (typeof wProps.text === "string" && CJK_RE.test(wProps.text)) ||
          (typeof wProps.placeholder === "string" && CJK_RE.test(wProps.placeholder)) ||
          (Array.isArray(wProps.options) && wProps.options.some((o) => typeof o === "string" && CJK_RE.test(o)));
        const fs = montserratSize(st.fontSize);
        if (widgetHasCjk) {
          call("lv_obj_set_style_text_font", "&lv_font_source_han_sans_sc_16_cjk", "LV_PART_MAIN");
        } else if (fs) {
          call("lv_obj_set_style_text_font", "&lv_font_montserrat_" + fs, "LV_PART_MAIN");
        }
        if (st.textAlign && ["left", "center", "right"].includes(st.textAlign)) {
          call("lv_obj_set_style_text_align", "LV_TEXT_ALIGN_" + st.textAlign.toUpperCase(), "LV_PART_MAIN");
        }
        if (!widget.visible) call("lv_obj_set_hidden", "true");
        if (widget.disabled) call("lv_obj_set_disabled", "true");

        const text = typeof pr.text === "string" ? pr.text : null;
        const range = (prefix: string, defMax = 100) => {
          const min = int(pr.min, 0);
          const max = int(pr.max, defMax);
          call(prefix + "_set_range", min, max > min ? max : min + 1);
          return int(pr.value, min);
        };
        switch (widget.type) {
          case "label":
            if (text !== null) call("lv_label_set_text", q(text));
            break;
          case "button":
            L(w + "_label = lv_label_create(" + w + ")");
            L("lv_label_set_text(" + w + "_label, " + q(text ?? widget.name) + ")");
            L("lv_obj_center(" + w + "_label)");
            break;
          case "led":
            call("lv_led_set_color", "lv_color_hex(" + hexColorToRgb24(typeof pr.onColor === "string" ? pr.onColor : st.backgroundColor, "0x22C55E") + ")");
            call(toBool(pr.on ?? pr.initialOn) ? "lv_led_on" : "lv_led_off");
            break;
          case "bar": call("lv_bar_set_value", range("lv_bar"), "LV_ANIM_OFF"); break;
          case "slider": call("lv_slider_set_value", range("lv_slider"), "LV_ANIM_OFF"); break;
          case "arc":
          case "gauge":
            call("lv_arc_set_value", range("lv_arc"));
            if (widget.type === "gauge" || pr.adjustable === false) call("lv_obj_set_clickable", "false");
            break;
          case "spinbox": {
            const v = range("lv_spinbox", 999);
            if (pr.step !== undefined) call("lv_spinbox_set_step", Math.max(1, int(pr.step, 1)));
            call("lv_spinbox_set_value", v);
            break;
          }
          case "checkbox":
          case "radio":
            call("lv_checkbox_set_text", q(text ?? ""));
            if (toBool(pr.checked)) call("lv_obj_set_checked", "true");
            break;
          case "switch":
            if (toBool(pr.checked)) call("lv_obj_set_checked", "true");
            break;
          case "dropdown":
            if (typeof pr.options === "string") call("lv_dropdown_set_options", q(pr.options));
            if (pr.selectedIndex !== undefined) call("lv_dropdown_set_selected", Math.max(0, int(pr.selectedIndex)));
            break;
          case "textarea":
            if (pr.oneLine !== undefined) call("lv_textarea_set_one_line", String(toBool(pr.oneLine)));
            if (typeof pr.placeholder === "string") call("lv_textarea_set_placeholder_text", q(pr.placeholder));
            if (text) call("lv_textarea_set_text", q(text));
            break;
          case "table":
            if (pr.rows !== undefined) call("lv_table_set_row_count", Math.max(1, int(pr.rows, 1)));
            if (pr.cols !== undefined) call("lv_table_set_column_count", Math.max(1, int(pr.cols, 1)));
            break;
          case "chart":
            call("lv_chart_set_type", pr.chartType === "bar" ? "LV_CHART_TYPE_BAR" : "LV_CHART_TYPE_LINE");
            if (pr.pointCount !== undefined) call("lv_chart_set_point_count", Math.max(1, int(pr.pointCount, 10)));
            break;
          case "spinner":
            if (pr.spinTimeMs !== undefined) call("lv_spinner_set_anim_params", Math.max(1, int(pr.spinTimeMs, 1000)), int(pr.arcLengthDeg, 60));
            break;
          case "list":
            if (typeof pr.items === "string") for (const item of pr.items.split("\n")) L("lv_label_set_text(lv_label_create(" + w + "), " + q(item) + ")");
            break;
          case "image":
          case "icon": {
            const refId =
              widget.assetRefs[0] ??
              (typeof pr.assetId === "string" ? pr.assetId : undefined) ??
              (typeof pr.src === "string" ? pr.src : undefined);
            const imgAsset = refId
              ? project.assets.entries.find(
                  (a) => (a.kind === "image" || a.kind === "icon") && (a.id === refId || a.relativePath === refId)
                )
              : undefined;
            if (imgAsset) {
              call("lv_image_set_src", "&" + imageAssetSymbol(imgAsset.id));
            }
            break;
          }
          case "image_button": {
            const refId =
              widget.assetRefs[0] ??
              (typeof pr.assetId === "string" ? pr.assetId : undefined) ??
              (typeof pr.src === "string" ? pr.src : undefined);
            const imgAsset = refId
              ? project.assets.entries.find(
                  (a) => (a.kind === "image" || a.kind === "icon") && (a.id === refId || a.relativePath === refId)
                )
              : undefined;
            if (imgAsset) {
              L("lv_imagebutton_set_src(" + w + ", LV_IMAGEBUTTON_STATE_RELEASED, NULL, &" + imageAssetSymbol(imgAsset.id) + ", NULL)");
            }
            break;
          }
          case "container":
            if (pr.scrollable === false) call("lv_obj_set_scrollable", "false");
            break;
        }
        bindEvents("widget", widget.id, w);
      });
    }
    bindEvents("page", page.id, pageSym);
  }
  if (entryPage) L("lv_screen_load(" + uiSymbol(entryPage.id) + ")");
  sb.line("}");
  sb.line("");
  sb.raw(UI_IMPL);
  const builtSrc = sb.build();

  return [
    emitComponentManifest("firmware/components/nexora_ui"),
    { relativePath: "firmware/components/nexora_ui/CMakeLists.txt", content: cmakeContent, sourceIrIds: [], sourceMapEntries: [] },
    { relativePath: headerPath, content: builtHeader.content, sourceIrIds: [], sourceMapEntries: builtHeader.spans },
    { relativePath: srcPath, content: builtSrc.content, sourceIrIds: [], sourceMapEntries: builtSrc.spans },
  ];
}

const UI_API = "void nexora_ui_switch_page(lv_obj_t *page);\nvoid nexora_ui_set_text(lv_obj_t *obj, const char *text);\nvoid nexora_ui_set_led_state(lv_obj_t *led, bool on);\nvoid nexora_ui_set_value(lv_obj_t *obj, int32_t value);\nint32_t nexora_ui_get_value(lv_obj_t *obj);\nconst char *nexora_ui_get_text(lv_obj_t *obj);\nvoid nexora_ui_set_checked(lv_obj_t *obj, bool checked);\nvoid nexora_ui_set_visible(lv_obj_t *obj, bool visible);\nvoid nexora_ui_set_enabled(lv_obj_t *obj, bool enabled);\nvoid nexora_ui_set_bg_color(lv_obj_t *obj, uint32_t rgb);\nvoid nexora_ui_set_text_color(lv_obj_t *obj, uint32_t rgb);\nvoid nexora_ui_show_toast(const char *text, uint32_t duration_ms);";
const UI_IMPL = `
void nexora_ui_switch_page(lv_obj_t *page) {
    if (page != NULL) lv_screen_load(page);
}

void nexora_ui_set_text(lv_obj_t *obj, const char *text) {
    if (obj == NULL || text == NULL) return;
    if (lv_obj_check_type(obj, &lv_label_class)) {
        lv_label_set_text(obj, text);
    } else if (lv_obj_check_type(obj, &lv_checkbox_class)) {
        lv_checkbox_set_text(obj, text);
    } else if (lv_obj_check_type(obj, &lv_textarea_class)) {
        lv_textarea_set_text(obj, text);
    } else if (lv_obj_check_type(obj, &lv_button_class)) {
        lv_obj_t *child = lv_obj_get_child(obj, 0);
        if (child != NULL && lv_obj_check_type(child, &lv_label_class)) lv_label_set_text(child, text);
    }
}

void nexora_ui_set_led_state(lv_obj_t *led, bool on) {
    if (led == NULL || !lv_obj_check_type(led, &lv_led_class)) return;
    if (on) lv_led_on(led); else lv_led_off(led);
}

void nexora_ui_set_value(lv_obj_t *obj, int32_t value) {
    if (obj == NULL) return;
    if (lv_obj_check_type(obj, &lv_slider_class)) lv_slider_set_value(obj, value, LV_ANIM_OFF);
    else if (lv_obj_check_type(obj, &lv_bar_class)) lv_bar_set_value(obj, value, LV_ANIM_OFF);
    else if (lv_obj_check_type(obj, &lv_arc_class)) lv_arc_set_value(obj, value);
    else if (lv_obj_check_type(obj, &lv_spinbox_class)) lv_spinbox_set_value(obj, value);
    else if (lv_obj_check_type(obj, &lv_dropdown_class)) lv_dropdown_set_selected(obj, value < 0 ? 0 : (uint32_t)value);
    else if (lv_obj_check_type(obj, &lv_led_class)) nexora_ui_set_led_state(obj, value != 0);
    else lv_obj_set_checked(obj, value != 0);
}

int32_t nexora_ui_get_value(lv_obj_t *obj) {
    if (obj == NULL) return 0;
    if (lv_obj_check_type(obj, &lv_slider_class)) return lv_slider_get_value(obj);
    if (lv_obj_check_type(obj, &lv_bar_class)) return lv_bar_get_value(obj);
    if (lv_obj_check_type(obj, &lv_arc_class)) return lv_arc_get_value(obj);
    if (lv_obj_check_type(obj, &lv_spinbox_class)) return lv_spinbox_get_value(obj);
    if (lv_obj_check_type(obj, &lv_dropdown_class)) return (int32_t)lv_dropdown_get_selected(obj);
    if (lv_obj_check_type(obj, &lv_led_class)) return lv_led_get_brightness(obj) > LV_LED_BRIGHT_MIN ? 1 : 0;
    return lv_obj_is_checked(obj) ? 1 : 0;
}

const char *nexora_ui_get_text(lv_obj_t *obj) {
    if (obj == NULL) return "";
    if (lv_obj_check_type(obj, &lv_label_class)) return lv_label_get_text(obj);
    if (lv_obj_check_type(obj, &lv_textarea_class)) return lv_textarea_get_text(obj);
    return "";
}

void nexora_ui_set_checked(lv_obj_t *obj, bool checked) {
    if (obj == NULL) return;
    if (lv_obj_check_type(obj, &lv_led_class)) nexora_ui_set_led_state(obj, checked);
    else lv_obj_set_checked(obj, checked);
}

void nexora_ui_set_visible(lv_obj_t *obj, bool visible) {
    if (obj != NULL) lv_obj_set_hidden(obj, !visible);
}

void nexora_ui_set_enabled(lv_obj_t *obj, bool enabled) {
    if (obj != NULL) lv_obj_set_disabled(obj, !enabled);
}

void nexora_ui_set_bg_color(lv_obj_t *obj, uint32_t rgb) {
    if (obj == NULL) return;
    if (lv_obj_check_type(obj, &lv_led_class)) {
        lv_led_set_color(obj, lv_color_hex(rgb));
        return;
    }
    lv_part_t part = lv_obj_has_class(obj, &lv_bar_class) ? LV_PART_INDICATOR : LV_PART_MAIN;
    lv_obj_set_style_bg_color(obj, lv_color_hex(rgb), part);
    lv_obj_set_style_bg_opa(obj, LV_OPA_COVER, part);
}

void nexora_ui_set_text_color(lv_obj_t *obj, uint32_t rgb) {
    if (obj != NULL) lv_obj_set_style_text_color(obj, lv_color_hex(rgb), LV_PART_MAIN);
}

static lv_obj_t *s_toast;

static void nexora_toast_deleted(lv_event_t *e) {
    (void)e;
    s_toast = NULL;
}

void nexora_ui_show_toast(const char *text, uint32_t duration_ms) {
    if (text == NULL) return;
    if (s_toast != NULL) lv_obj_delete(s_toast);
    s_toast = lv_label_create(lv_layer_top());
    lv_label_set_text(s_toast, text);
    lv_obj_set_style_bg_color(s_toast, lv_color_hex(0x000000), LV_PART_MAIN);
    lv_obj_set_style_bg_opa(s_toast, LV_OPA_80, LV_PART_MAIN);
    lv_obj_set_style_text_color(s_toast, lv_color_hex(0xFFFFFF), LV_PART_MAIN);
    lv_obj_set_style_pad_all(s_toast, 8, LV_PART_MAIN);
    lv_obj_set_style_radius(s_toast, 6, LV_PART_MAIN);
    lv_obj_align(s_toast, LV_ALIGN_BOTTOM_MID, 0, -16);
    lv_obj_add_event_cb(s_toast, nexora_toast_deleted, LV_EVENT_DELETE, NULL);
    lv_obj_delete_delayed(s_toast, duration_ms ? duration_ms : 2000);
}
`;
