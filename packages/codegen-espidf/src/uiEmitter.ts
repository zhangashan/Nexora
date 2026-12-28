import type { NexoraProject, UiWidget } from "@nexora/core-model";
import {
  escapeCString,
  hexColorToRgb24,
  MappedCodeBuilder,
  sanitizeCIdentifier,
  type EmittedFile,
} from "./utils.js";

function lvglCreateCallForWidget(widget: UiWidget, parentExpr: string): string {
  switch (widget.type) {
    case "label":
      return `lv_label_create(${parentExpr})`;
    case "button":
      return `lv_button_create(${parentExpr})`;
    case "image":
      return `lv_image_create(${parentExpr})`;
    case "image_button":
      return `lv_imagebutton_create(${parentExpr})`;
    case "led":
      return `lv_led_create(${parentExpr})`;
    case "switch":
      return `lv_switch_create(${parentExpr})`;
    case "checkbox":
      return `lv_checkbox_create(${parentExpr})`;
    case "slider":
      return `lv_slider_create(${parentExpr})`;
    case "bar":
      return `lv_bar_create(${parentExpr})`;
    case "arc":
      return `lv_arc_create(${parentExpr})`;
    case "dropdown":
      return `lv_dropdown_create(${parentExpr})`;
    case "textarea":
      return `lv_textarea_create(${parentExpr})`;
    case "spinbox":
      return `lv_spinbox_create(${parentExpr})`;
    case "list":
      return `lv_list_create(${parentExpr})`;
    case "table":
      return `lv_table_create(${parentExpr})`;
    case "chart":
      return `lv_chart_create(${parentExpr})`;
    case "spinner":
      return `lv_spinner_create(${parentExpr})`;
    default:
      return `lv_obj_create(${parentExpr})`;
  }
}

function lvglEventEnum(eventType: string): string {
  switch (eventType) {
    case "onClick":
      return "LV_EVENT_CLICKED";
    case "onPress":
      return "LV_EVENT_PRESSED";
    case "onRelease":
      return "LV_EVENT_RELEASED";
    case "onLongPress":
      return "LV_EVENT_LONG_PRESSED";
    case "onValueChange":
      return "LV_EVENT_VALUE_CHANGED";
    default:
      return "LV_EVENT_CLICKED";
  }
}

export function emitUiComponent(project: NexoraProject): EmittedFile[] {
  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_ui.c"',
    '    INCLUDE_DIRS "include"',
    "    REQUIRES lvgl nexora_assets",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_ui/include/nexora_ui.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stdbool.h>");
  hb.line('#include "lvgl.h"');
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  for (const page of project.ui.pages) {
    const pageSym = `ui_${sanitizeCIdentifier(page.id)}`;
    hb.line(`extern lv_obj_t *${pageSym};`);
    for (const widget of page.widgets) {
      const wSym = `ui_${sanitizeCIdentifier(widget.id)}`;
      hb.line(`extern lv_obj_t *${wSym};`);
      if (widget.type === "button") {
        hb.line(`extern lv_obj_t *${wSym}_label;`);
      }
    }
  }
  hb.line("");
  hb.line("void nexora_ui_init(void);");
  hb.line("void nexora_ui_switch_page(lv_obj_t *page);");
  hb.line("void nexora_ui_set_text(lv_obj_t *obj, const char *text);");
  hb.line("void nexora_ui_set_led_state(lv_obj_t *led, bool on);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_ui/nexora_ui.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_ui.h"');
  sb.line("#include <stddef.h>");
  sb.line("");

  for (const ev of project.logic.events) {
    if (!ev.enabled || ev.sourceKind !== "widget") continue;
    const handlerSym = `nexora_on_${sanitizeCIdentifier(ev.id)}`;
    sb.line(`extern void ${handlerSym}(lv_event_t *e) __attribute__((weak));`);
  }
  sb.line("");

  for (const page of project.ui.pages) {
    sb.line(`lv_obj_t *ui_${sanitizeCIdentifier(page.id)} = NULL;`);
    for (const widget of page.widgets) {
      const wSym = `ui_${sanitizeCIdentifier(widget.id)}`;
      sb.line(`lv_obj_t *${wSym} = NULL;`);
      if (widget.type === "button") {
        sb.line(`lv_obj_t *${wSym}_label = NULL;`);
      }
    }
  }
  sb.line("");

  const entryPage =
    project.ui.pages.find((p) => p.isEntryPage) ?? project.ui.pages[0] ?? null;

  sb.line("void nexora_ui_init(void) {");
  for (const page of project.ui.pages) {
    const pageSym = `ui_${sanitizeCIdentifier(page.id)}`;
    sb.block({ pageId: page.id, symbol: pageSym }, () => {
      sb.line(`    ${pageSym} = lv_obj_create(NULL);`);
      sb.line(
        `    lv_obj_set_style_bg_color(${pageSym}, lv_color_hex(${hexColorToRgb24(page.backgroundColor, "0x0F172A")}), LV_PART_MAIN);`
      );
      sb.line(`    lv_obj_set_style_bg_opa(${pageSym}, LV_OPA_COVER, LV_PART_MAIN);`);
    });

    const sortedWidgets = [...page.widgets].sort((a, b) => a.zIndex - b.zIndex);
    for (const widget of sortedWidgets) {
      const wSym = `ui_${sanitizeCIdentifier(widget.id)}`;
      const parentExpr = widget.parentId
        ? `ui_${sanitizeCIdentifier(widget.parentId)}`
        : pageSym;

      sb.block({ pageId: page.id, widgetId: widget.id, symbol: wSym }, () => {
        sb.line(`    ${wSym} = ${lvglCreateCallForWidget(widget, parentExpr)};`);
        sb.line(`    lv_obj_set_pos(${wSym}, ${widget.x}, ${widget.y});`);
        sb.line(`    lv_obj_set_size(${wSym}, ${widget.width}, ${widget.height});`);

        if (widget.style.backgroundColor) {
          sb.line(
            `    lv_obj_set_style_bg_color(${wSym}, lv_color_hex(${hexColorToRgb24(widget.style.backgroundColor)}), LV_PART_MAIN);`
          );
          sb.line(`    lv_obj_set_style_bg_opa(${wSym}, LV_OPA_COVER, LV_PART_MAIN);`);
        }
        if (widget.style.textColor) {
          sb.line(
            `    lv_obj_set_style_text_color(${wSym}, lv_color_hex(${hexColorToRgb24(widget.style.textColor)}), LV_PART_MAIN);`
          );
        }
        if (widget.style.borderRadius !== undefined) {
          sb.line(`    lv_obj_set_style_radius(${wSym}, ${widget.style.borderRadius}, LV_PART_MAIN);`);
        }
        if (widget.style.padding !== undefined) {
          sb.line(`    lv_obj_set_style_pad_all(${wSym}, ${widget.style.padding}, LV_PART_MAIN);`);
        }
        if (!widget.visible) {
          sb.line(`    lv_obj_add_flag(${wSym}, LV_OBJ_FLAG_HIDDEN);`);
        }
        if (widget.disabled) {
          sb.line(`    lv_obj_add_state(${wSym}, LV_STATE_DISABLED);`);
        }

        const textProp = typeof widget.props.text === "string" ? widget.props.text : null;
        if (widget.type === "label" && textProp !== null) {
          sb.line(`    lv_label_set_text(${wSym}, "${escapeCString(textProp)}");`);
        } else if (widget.type === "button") {
          sb.line(`    ${wSym}_label = lv_label_create(${wSym});`);
          sb.line(
            `    lv_label_set_text(${wSym}_label, "${escapeCString(textProp ?? widget.name)}");`
          );
          sb.line(`    lv_obj_center(${wSym}_label);`);
        } else if (widget.type === "led") {
          const ledColor =
            typeof widget.props.onColor === "string"
              ? hexColorToRgb24(widget.props.onColor, "0x22C55E")
              : "0x22C55E";
          sb.line(`    lv_led_set_color(${wSym}, lv_color_hex(${ledColor}));`);
          if (widget.props.initialOn === true) {
            sb.line(`    lv_led_on(${wSym});`);
          } else {
            sb.line(`    lv_led_off(${wSym});`);
          }
        }

        const widgetEvents = project.logic.events.filter(
          (ev) => ev.enabled && ev.sourceKind === "widget" && ev.sourceId === widget.id
        );
        for (const ev of widgetEvents) {
          const handlerSym = `nexora_on_${sanitizeCIdentifier(ev.id)}`;
          sb.line(
            `    if (${handlerSym} != NULL) lv_obj_add_event_cb(${wSym}, ${handlerSym}, ${lvglEventEnum(ev.eventType)}, NULL);`
          );
        }
      });
    }
  }

  if (entryPage) {
    sb.line(`    lv_screen_load(ui_${sanitizeCIdentifier(entryPage.id)});`);
  }
  sb.line("}");
  sb.line("");
  sb.line("void nexora_ui_switch_page(lv_obj_t *page) {");
  sb.line("    if (page != NULL) lv_screen_load(page);");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_ui_set_text(lv_obj_t *obj, const char *text) {");
  sb.line("    if (obj != NULL && text != NULL) lv_label_set_text(obj, text);");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_ui_set_led_state(lv_obj_t *led, bool on) {");
  sb.line("    if (led == NULL) return;");
  sb.line("    if (on) lv_led_on(led); else lv_led_off(led);");
  sb.line("}");

  const builtSrc = sb.build();

  return [
    {
      relativePath: "firmware/components/nexora_ui/CMakeLists.txt",
      content: cmakeContent,
      sourceIrIds: [],
      sourceMapEntries: [],
    },
    {
      relativePath: headerPath,
      content: builtHeader.content,
      sourceIrIds: [],
      sourceMapEntries: builtHeader.spans,
    },
    {
      relativePath: srcPath,
      content: builtSrc.content,
      sourceIrIds: [],
      sourceMapEntries: builtSrc.spans,
    },
  ];
}
