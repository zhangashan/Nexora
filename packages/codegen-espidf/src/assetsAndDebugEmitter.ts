import {
  NEXORA_PROTO_SOF_0,
  NEXORA_PROTO_SOF_1,
  NEXORA_PROTO_VERSION,
  type NexoraProject,
} from "@nexora/core-model";
import {
  escapeCString,
  MappedCodeBuilder,
  sanitizeCIdentifier,
  type EmittedFile,
} from "./utils.js";

export function emitAssetsComponent(project: NexoraProject): EmittedFile[] {
  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_assets.c"',
    '    INCLUDE_DIRS "include"',
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_assets/include/nexora_assets.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stddef.h>");
  hb.line("#include <stdint.h>");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  hb.line("typedef struct {");
  hb.line("    const char *id;");
  hb.line("    const char *name;");
  hb.line("    const char *kind;");
  hb.line("    const char *relative_path;");
  hb.line("    uint32_t size_bytes;");
  hb.line("    uint16_t width;");
  hb.line("    uint16_t height;");
  hb.line("} nexora_asset_desc_t;");
  hb.line("");
  hb.line(`#define NEXORA_ASSET_COUNT (${project.assets.entries.length})`);
  hb.line("void nexora_assets_init(void);");
  hb.line("const nexora_asset_desc_t *nexora_assets_find(const char *asset_id);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_assets/nexora_assets.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_assets.h"');
  sb.line("#include <string.h>");
  sb.line("");
  sb.line("static const nexora_asset_desc_t s_assets[] = {");
  if (project.assets.entries.length === 0) {
    sb.line('    { "", "", "none", "", 0, 0, 0 }');
  } else {
    for (const entry of project.assets.entries) {
      sb.block({ assetId: entry.id }, () => {
        sb.line(
          `    { "${escapeCString(entry.id)}", "${escapeCString(entry.name)}", "${entry.kind}", "${escapeCString(entry.relativePath)}", ${entry.sizeBytes}U, ${entry.width ?? 0}U, ${entry.height ?? 0}U },`
        );
      });
    }
  }
  sb.line("};");
  sb.line("");
  sb.line("void nexora_assets_init(void) {");
  sb.line("    /* Asset registry initialized */");
  sb.line("}");
  sb.line("");
  sb.line("const nexora_asset_desc_t *nexora_assets_find(const char *asset_id) {");
  sb.line("    if (asset_id == NULL) return NULL;");
  sb.line("    const size_t count = NEXORA_ASSET_COUNT;");
  sb.line("    for (size_t i = 0; i < count; ++i) {");
  sb.line("        if (strcmp(s_assets[i].id, asset_id) == 0) return &s_assets[i];");
  sb.line("    }");
  sb.line("    return NULL;");
  sb.line("}");
  const builtSrc = sb.build();

  return [
    {
      relativePath: "firmware/components/nexora_assets/CMakeLists.txt",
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

export function emitDebugAgentComponent(
  project: NexoraProject,
  projectModelHash: string
): EmittedFile[] {
  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_debug_agent.c"',
    '    INCLUDE_DIRS "include"',
    "    REQUIRES driver nexora_bsp nexora_ui nexora_logic",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_debug_agent/include/nexora_debug_agent.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stdbool.h>");
  hb.line("#include <stdint.h>");
  hb.line('#include "esp_err.h"');
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  hb.line(`#define NEXORA_DEBUG_PROTO_SOF_0      (0x${NEXORA_PROTO_SOF_0.toString(16).toUpperCase()})`);
  hb.line(`#define NEXORA_DEBUG_PROTO_SOF_1      (0x${NEXORA_PROTO_SOF_1.toString(16).toUpperCase()})`);
  hb.line(`#define NEXORA_DEBUG_PROTO_VERSION    (${NEXORA_PROTO_VERSION})`);
  hb.line(`#define NEXORA_DEBUG_FIRMWARE_VERSION "${escapeCString(project.generated.firmwareVersion || "0.1.0")}"`);
  hb.line(`#define NEXORA_DEBUG_MODEL_HASH       "${projectModelHash}"`);
  hb.line(`#define NEXORA_DEBUG_BAUD_RATE        (${project.debug.session.baudRate})`);
  hb.line("");
  hb.line("esp_err_t nexora_debug_agent_init(void);");
  hb.line("void nexora_debug_agent_poll(void);");
  hb.line("void nexora_debug_agent_report_touch(const char *widget_id, const char *event_type);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");
  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_debug_agent/nexora_debug_agent.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_debug_agent.h"');
  sb.line('#include "nexora_logic.h"');
  sb.line('#include "nexora_ui.h"');
  sb.line('#include "esp_log.h"');
  sb.line("");
  sb.line('static const char *TAG = "nexora_debug_agent";');
  sb.line("");
  sb.line("typedef struct {");
  sb.line("    const char *id;");
  sb.line("    const char *type;");
  sb.line("    void *ptr;");
  sb.line("} nexora_watch_var_t;");
  sb.line("");
  sb.line("static const nexora_watch_var_t s_watch_vars[] = {");
  const watchedVars = project.logic.variables.filter(
    (v) => v.debugWatch || project.debug.watch.variableIds.includes(v.id)
  );
  if (watchedVars.length === 0) {
    sb.line('    { "", "none", NULL }');
  } else {
    for (const v of watchedVars) {
      sb.line(`    { "${escapeCString(v.id)}", "${v.type}", (void *)&${v.cSymbol} },`);
    }
  }
  sb.line("};");
  sb.line("");
  sb.line("static const char *s_watch_widgets[] = {");
  if (project.debug.watch.widgetIds.length === 0) {
    sb.line('    ""');
  } else {
    for (const wid of project.debug.watch.widgetIds) {
      sb.line(`    "${escapeCString(wid)}", /* ui_${sanitizeCIdentifier(wid)} */`);
    }
  }
  sb.line("};");
  sb.line("");
  sb.line("esp_err_t nexora_debug_agent_init(void) {");
  sb.line("    (void)s_watch_vars;");
  sb.line("    (void)s_watch_widgets;");
  sb.line(
    '    ESP_LOGI(TAG, "nexora_debug_agent v%d ready (fw=%s, hash=%.12s, vars=%d)", NEXORA_DEBUG_PROTO_VERSION, NEXORA_DEBUG_FIRMWARE_VERSION, NEXORA_DEBUG_MODEL_HASH, ' +
      `${watchedVars.length});`
  );
  sb.line("    return ESP_OK;");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_debug_agent_poll(void) {");
  sb.line("    /* Binary frame SOF=0xAA55 rx/tx dispatch loop hook */");
  sb.line("}");
  sb.line("");
  sb.line("void nexora_debug_agent_report_touch(const char *widget_id, const char *event_type) {");
  sb.line('    ESP_LOGD(TAG, "touch report widget=%s event=%s", widget_id ? widget_id : "", event_type ? event_type : "");');
  sb.line("}");
  const builtSrc = sb.build();

  return [
    {
      relativePath: "firmware/components/nexora_debug_agent/CMakeLists.txt",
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
