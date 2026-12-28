import {
  ESP32_S3_RESERVED_FLASH_GPIOS,
  ESP32_S3_STRAPPING_GPIOS,
  ESP32_S3_USB_GPIOS,
  validateProjectModel,
  type AiProjectContextSummary,
  type NexoraProject,
  type PageId,
  type ProjectDiagnostic,
  type WidgetId,
} from "@nexora/core-model";

export interface AiContextAttachments {
  includeUi: boolean;
  includeHardware: boolean;
  includeLogic: boolean;
  includeUserCode: boolean;
  includeDiagnostics: boolean;
  includeSerialLogs: boolean;
}

export const DEFAULT_AI_CONTEXT_ATTACHMENTS: AiContextAttachments = {
  includeUi: true,
  includeHardware: true,
  includeLogic: true,
  includeUserCode: true,
  includeDiagnostics: true,
  includeSerialLogs: true,
};

export interface AiContextBuildInput {
  project: NexoraProject;
  activePageId?: PageId;
  selectedWidgetId?: WidgetId;
  recentDiagnostics?: ProjectDiagnostic[];
  compileErrors?: string[];
  serialLogs?: string[];
  attachments?: Partial<AiContextAttachments>;
}

export interface AiRichProjectContext {
  summary: AiProjectContextSummary;
  attachments: AiContextAttachments;
  activePageId?: PageId;
  selectedWidgetId?: WidgetId;
  displayDetail?: {
    driverIc: string;
    interface: string;
    width: number;
    height: number;
    rotation: number;
    colorFormat: string;
    spiFreqHz?: number;
  };
  pagesDetail?: Array<{
    id: string;
    name: string;
    isEntryPage: boolean;
    widgets: Array<{
      id: string;
      name: string;
      type: string;
      bounds: { x: number; y: number; width: number; height: number };
      text?: string;
    }>;
  }>;
  variablesDetail?: Array<{
    id: string;
    name: string;
    type: string;
    initialValue: unknown;
    scope: string;
  }>;
  eventsDetail?: Array<{
    id: string;
    name: string;
    sourceKind: string;
    sourceId?: string;
    eventType: string;
    handlerKind: string;
    irHandlerNodeId?: string;
  }>;
  blocklyBlockCount?: number;
  gpioDetail?: Array<{
    id: string;
    gpio: number;
    label: string;
    mode: string;
    ownerId: string;
    ownerKind: string;
  }>;
  suggestedFreeGpios?: number[];
  peripheralsDetail?: Array<{
    id: string;
    name: string;
    kind: string;
    pinIds: string[];
  }>;
  userCodeNodes?: Array<{
    id: string;
    name: string;
    filePath: string;
    language: string;
    exportedSymbols: string[];
  }>;
  diagnostics: ProjectDiagnostic[];
  compileErrors: string[];
  serialLogs: string[];
}

const RECOMMENDED_SAFE_ESP32S3_GPIOS = [
  4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 21, 38, 39, 40, 41, 42,
];

/**
 * 构造符合 @nexora/core-model 契约的精简项目上下文摘要 (AiProjectContextSummary)。
 */
export function buildProjectContextSummary(
  project: NexoraProject,
  recentDiagnostics?: ProjectDiagnostic[]
): AiProjectContextSummary {
  const diagnostics = recentDiagnostics ?? validateProjectModel(project).diagnostics;
  const display = project.hardware.display;

  return {
    projectName: project.meta.name,
    chip: project.hardware.board.chip,
    display: `${display.driverIc} ${display.width}x${display.height} ${display.interface}`,
    pages: project.ui.pages.map((p) => ({
      id: p.id,
      name: p.name,
      widgetCount: p.widgets.length,
    })),
    gpioSummary: project.hardware.pins.map((pin) => ({
      gpio: pin.gpio,
      label: pin.label,
      ownerKind: pin.ownerKind,
    })),
    variables: project.logic.variables.map((v) => ({
      id: v.id,
      name: v.name,
      type: v.type,
    })),
    recentDiagnostics: diagnostics.slice(0, 20),
  };
}

/**
 * 构造包含可控附件开关的详细项目上下文，供提示词注入与错误诊断使用。
 */
export function buildRichProjectContext(input: AiContextBuildInput): AiRichProjectContext {
  const attachments: AiContextAttachments = {
    ...DEFAULT_AI_CONTEXT_ATTACHMENTS,
    ...(input.attachments ?? {}),
  };

  const validation = validateProjectModel(input.project);
  const mergedDiagnostics: ProjectDiagnostic[] = [
    ...validation.diagnostics,
    ...(input.recentDiagnostics ?? []),
  ];
  // 按 code + targetId + message 去重
  const seenDiag = new Set<string>();
  const uniqueDiagnostics = mergedDiagnostics.filter((d) => {
    const key = `${d.code}|${d.targetId ?? ""}|${d.message}`;
    if (seenDiag.has(key)) return false;
    seenDiag.add(key);
    return true;
  });

  const summary = buildProjectContextSummary(input.project, uniqueDiagnostics);
  const result: AiRichProjectContext = {
    summary,
    attachments,
    activePageId: input.activePageId,
    selectedWidgetId: input.selectedWidgetId,
    diagnostics: attachments.includeDiagnostics ? uniqueDiagnostics.slice(0, 30) : [],
    compileErrors: attachments.includeDiagnostics ? (input.compileErrors ?? []).slice(0, 20) : [],
    serialLogs: attachments.includeSerialLogs ? (input.serialLogs ?? []).slice(-30) : [],
  };

  if (attachments.includeHardware) {
    const d = input.project.hardware.display;
    result.displayDetail = {
      driverIc: d.driverIc,
      interface: d.interface,
      width: d.width,
      height: d.height,
      rotation: d.rotation,
      colorFormat: d.colorFormat,
      spiFreqHz: d.spi?.freqHz,
    };
    result.gpioDetail = input.project.hardware.pins.map((p) => ({
      id: p.id,
      gpio: p.gpio,
      label: p.label,
      mode: p.mode,
      ownerId: p.ownerId,
      ownerKind: p.ownerKind,
    }));
    const usedGpios = new Set(input.project.hardware.pins.map((p) => p.gpio));
    result.suggestedFreeGpios = RECOMMENDED_SAFE_ESP32S3_GPIOS.filter(
      (g) =>
        !usedGpios.has(g) &&
        !ESP32_S3_RESERVED_FLASH_GPIOS.has(g) &&
        !ESP32_S3_STRAPPING_GPIOS.has(g) &&
        !ESP32_S3_USB_GPIOS.has(g)
    );
    result.peripheralsDetail = input.project.hardware.peripherals.map((periph) => ({
      id: periph.id,
      name: periph.name,
      kind: periph.kind,
      pinIds: [...periph.pinIds],
    }));
  }

  if (attachments.includeUi) {
    result.pagesDetail = input.project.ui.pages.map((page) => ({
      id: page.id,
      name: page.name,
      isEntryPage: page.isEntryPage,
      widgets: page.widgets.map((w) => ({
        id: w.id,
        name: w.name,
        type: w.type,
        bounds: { x: w.x, y: w.y, width: w.width, height: w.height },
        text: typeof w.props.text === "string" ? w.props.text : undefined,
      })),
    }));
  }

  if (attachments.includeLogic) {
    result.variablesDetail = input.project.logic.variables.map((v) => ({
      id: v.id,
      name: v.name,
      type: v.type,
      initialValue: v.initialValue,
      scope: v.scope,
    }));
    result.eventsDetail = input.project.logic.events.map((ev) => ({
      id: ev.id,
      name: ev.name,
      sourceKind: ev.sourceKind,
      sourceId: ev.sourceId,
      eventType: ev.eventType,
      handlerKind: ev.handlerKind,
      irHandlerNodeId: ev.irHandlerNodeId,
    }));
    const blocksObj = input.project.logic.blockly.workspace.blocks as
      | { blocks?: unknown[] }
      | undefined;
    result.blocklyBlockCount = Array.isArray(blocksObj?.blocks) ? blocksObj.blocks.length : 0;
  }

  if (attachments.includeUserCode) {
    result.userCodeNodes = input.project.user.customNodes.map((node) => ({
      id: node.id,
      name: node.name,
      filePath: node.filePath,
      language: node.language,
      exportedSymbols: [...node.exportedSymbols],
    }));
  }

  return result;
}

/**
 * 将详细项目上下文格式化为精简、高信息密度的 Markdown 提示词片段。
 */
export function formatProjectContextForPrompt(ctx: AiRichProjectContext): string {
  const sections: string[] = [
    `### 当前 Nexora 工程上下文`,
    `- 工程名称: ${ctx.summary.projectName}`,
    `- 目标芯片: ${ctx.summary.chip}`,
    `- 屏幕规格: ${ctx.summary.display}`,
  ];

  if (ctx.activePageId) {
    sections.push(`- 当前活动页面 ID: ${ctx.activePageId}`);
  }
  if (ctx.selectedWidgetId) {
    sections.push(`- 当前选中控件 ID: ${ctx.selectedWidgetId}`);
  }

  if (ctx.pagesDetail) {
    sections.push(`\n#### UI 页面与控件树`);
    for (const page of ctx.pagesDetail) {
      sections.push(`- 页面 ${page.id} ("${page.name}"${page.isEntryPage ? ", 入口页" : ""}):`);
      for (const w of page.widgets) {
        const textPart = w.text ? `, text="${w.text}"` : "";
        sections.push(
          `  - ${w.id} [${w.type}] "${w.name}" (${w.bounds.x},${w.bounds.y} ${w.bounds.width}x${w.bounds.height}${textPart})`
        );
      }
    }
  }

  if (ctx.gpioDetail) {
    sections.push(`\n#### 硬件引脚与外设`);
    for (const pin of ctx.gpioDetail) {
      sections.push(`- GPIO${pin.gpio}: ${pin.label} (${pin.id}, mode=${pin.mode}, owner=${pin.ownerKind}:${pin.ownerId})`);
    }
    if (ctx.suggestedFreeGpios && ctx.suggestedFreeGpios.length > 0) {
      sections.push(`- 推荐空闲安全 GPIO: ${ctx.suggestedFreeGpios.slice(0, 10).map((g) => `GPIO${g}`).join(", ")}`);
    }
    if (ctx.peripheralsDetail && ctx.peripheralsDetail.length > 0) {
      sections.push(
        `- 已配置外设: ${ctx.peripheralsDetail.map((p) => `${p.id}(${p.name}/${p.kind})`).join(", ")}`
      );
    }
  }

  if (ctx.variablesDetail || ctx.eventsDetail) {
    sections.push(`\n#### 统一变量与 Blockly 事件 (顶层积木数: ${ctx.blocklyBlockCount ?? 0})`);
    for (const v of ctx.variablesDetail ?? []) {
      sections.push(`- 变量 ${v.id}: ${v.name} (${v.type}, 初始值=${JSON.stringify(v.initialValue)})`);
    }
    for (const ev of ctx.eventsDetail ?? []) {
      sections.push(
        `- 事件 ${ev.id} ("${ev.name}"): ${ev.eventType} on ${ev.sourceKind}${ev.sourceId ? `(${ev.sourceId})` : ""}, handler=${ev.handlerKind}`
      );
    }
  }

  if (ctx.userCodeNodes && ctx.userCodeNodes.length > 0) {
    sections.push(`\n#### user/ 自定义 C/C++ 代码节点`);
    for (const node of ctx.userCodeNodes) {
      sections.push(
        `- ${node.id}: user/${node.filePath} (${node.language}, 导出符号: ${node.exportedSymbols.join(", ") || "无"})`
      );
    }
  }

  if (ctx.diagnostics.length > 0) {
    sections.push(`\n#### 模型校验与引脚冲突诊断`);
    for (const d of ctx.diagnostics) {
      sections.push(`- [${d.severity.toUpperCase()}][${d.code}] ${d.message}${d.targetId ? ` (目标: ${d.targetId})` : ""}`);
    }
  }

  if (ctx.compileErrors.length > 0) {
    sections.push(`\n#### 最近编译错误`);
    for (const err of ctx.compileErrors) {
      sections.push(`- ${err}`);
    }
  }

  if (ctx.serialLogs.length > 0) {
    sections.push(`\n#### 最近串口日志`);
    sections.push("```text\n" + ctx.serialLogs.join("\n") + "\n```");
  }

  return sections.join("\n");
}

/**
 * 构造嵌入式对话式开发的默认系统提示词，引导模型输出合法的 ProjectPatch JSON。
 */
export function buildEmbeddedSystemPrompt(customSystemPrompt?: string): string {
  const basePrompt = [
    "你是 Nexora 一体化嵌入式可视化开发平台的内置 AI 编程助手，专精 ESP32-S3、ST7789 SPI 屏幕、LVGL 9、ESP-IDF 5 与图形化 Blockly 逻辑开发。",
    "",
    "### 安全与架构约束",
    "1. 所有项目模型修改必须通过结构化 ProjectPatch (ModelAction[]) 描述，严禁要求修改 generated/ 目录。",
    "2. 自定义 C/C++ 代码仅允许放在 user/ 目录下（如 src/*.c、src/*.cpp、include/*.h），使用 user.upsert_custom_code_node 动作。",
    "3. ESP32-S3 严格避开 Flash/PSRAM 保留引脚（GPIO26~32），谨慎避开启动绑带脚（GPIO0/3/45/46）与原生 USB（GPIO19/20）。",
    "4. 所有新增对象 ID 须遵循稳定前缀规范：page_ / widget_ / var_ / event_ / pin_ / periph_ / code_ / ir_ / patch_。",
    "",
    "### 补丁输出格式",
    "当你的回答包含对项目的修改建议时，请在说明文字后附带一个 ```nexora-patch 代码块，内容为合法 JSON：",
    "```nexora-patch",
    "{",
    '  "title": "简短变更标题",',
    '  "description": "变更说明",',
    '  "actions": [',
    '    { "type": "ui.add_widget", "pageId": "page_main", "widget": { ... } }',
    "  ]",
    "}",
    "```",
  ].join("\n");

  if (customSystemPrompt && customSystemPrompt.trim().length > 0) {
    return `${basePrompt}\n\n### 用户附加系统提示词\n${customSystemPrompt.trim()}`;
  }
  return basePrompt;
}
