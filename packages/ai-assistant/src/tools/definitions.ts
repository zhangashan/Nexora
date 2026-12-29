import type { JsonSchema } from "./schema.js";

/**
 * AI 可执行操作（工具）定义。详细说明见 docs/AI_OPERATIONS.md。
 * kind:
 *  - read：只读，直接执行
 *  - propose：生成 ProjectPatchV2 提议，必须经用户预览确认后由前端 dispatchPatch 应用
 *  - job：长任务（编译），需用户确认后启动
 *  - history：撤销/重做，作用于统一撤销栈
 */
export type AiToolKind = "read" | "propose" | "job" | "history";
export type AiToolOwner = "architecture" | "blocks" | "ui" | "build" | "device";

export interface AiToolSafety {
  requiresPreview: boolean;
  requiresConfirmation: boolean;
  undoable: boolean;
  notes: string[];
}

export interface AiToolDefinition {
  name: string;
  title: string;
  description: string;
  kind: AiToolKind;
  owner: AiToolOwner[];
  inputSchema: JsonSchema;
  result: string;
  safety: AiToolSafety;
}

const str = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", description, minLength: 1, ...extra });
const num = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "number", description, ...extra });
const ID = "^[A-Za-z0-9_.:-]+$";
const id = (description: string): JsonSchema => str(description, { pattern: ID, maxLength: 128 });

export const UI_WIDGET_TYPES = [
  "label", "button", "image", "slider", "switch", "checkbox", "dropdown", "textarea", "bar", "arc",
  "chart", "led", "meter", "roller", "table", "keyboard", "container", "tabview", "list", "spinbox",
] as const;

const widgetGeometry = {
  x: num("左上角 x（像素）"),
  y: num("左上角 y（像素）"),
  width: num("宽度", { minimum: 1 }),
  height: num("高度", { minimum: 1 }),
};

const vmBlock: JsonSchema = {
  type: "object",
  description: "sb3 格式积木：{opcode, next, parent, inputs, fields, shadow, topLevel, x, y}",
  required: ["opcode"],
  properties: { opcode: str("积木 opcode，如 nxui_setText、control_repeat") },
};

const script: JsonSchema = {
  type: "object",
  description: "一段脚本：rootId 为帽子/顶层积木，blocks 为该脚本包含的全部积木",
  required: ["rootId", "blocks"],
  additionalProperties: false,
  properties: {
    rootId: id("根积木 ID"),
    blocks: { type: "object", description: "BlockId -> VmBlock" },
  },
};
void vmBlock;

const propose = (notes: string[] = []): AiToolSafety => ({
  requiresPreview: true,
  requiresConfirmation: true,
  undoable: true,
  notes: ["只生成提议补丁，不直接修改项目", "经用户在变更预览中确认后由 dispatchPatch 原子应用", "应用后进入统一撤销栈，可一键撤销", ...notes],
});
const readOnly: AiToolSafety = { requiresPreview: false, requiresConfirmation: false, undoable: false, notes: ["只读，不修改项目"] };

export const AI_TOOL_DEFINITIONS: readonly AiToolDefinition[] = [
  {
    name: "project_get_context",
    title: "读取项目上下文",
    description: "读取当前项目摘要：页面/控件树、变量、积木脚本、硬件与引脚占用、当前页与选中控件。",
    kind: "read",
    owner: ["architecture"],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        include: { type: "array", items: { type: "string", enum: ["ui", "blocks", "variables", "hardware", "userCode"] } },
      },
    },
    result: "{ projectName, activePageId, selectedWidgetIds, pages, variables, scripts, hardware }",
    safety: readOnly,
  },
  {
    name: "ui_add_page",
    title: "新增屏幕页面",
    description: "新增一个屏幕页面。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: {
      type: "object",
      required: ["name"],
      additionalProperties: false,
      properties: { name: str("页面名称", { maxLength: 64 }), backgroundColor: str("背景色 #RRGGBB", { pattern: "^#[0-9A-Fa-f]{6}$" }) },
    },
    result: "proposedPatch: [ui.add_page]",
    safety: propose(),
  },
  {
    name: "ui_update_page",
    title: "修改屏幕页面",
    description: "修改页面名称、背景色、尺寸等属性。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: {
      type: "object",
      required: ["pageId", "patch"],
      additionalProperties: false,
      properties: {
        pageId: id("页面 ID"),
        patch: {
          type: "object",
          additionalProperties: false,
          properties: { name: str("页面名称"), backgroundColor: str("背景色"), width: num("宽", { minimum: 1 }), height: num("高", { minimum: 1 }) },
        },
      },
    },
    result: "proposedPatch: [ui.update_page]",
    safety: propose(),
  },
  {
    name: "ui_remove_page",
    title: "删除屏幕页面",
    description: "删除页面及其全部控件。最后一页不可删除。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: { type: "object", required: ["pageId"], additionalProperties: false, properties: { pageId: id("页面 ID") } },
    result: "proposedPatch: [ui.remove_page]",
    safety: propose(["删除类操作在预览中高亮显示受影响控件与事件脚本"]),
  },
  {
    name: "ui_add_widget",
    title: "添加屏幕控件",
    description: "在指定页面添加控件（标签、按钮、滑块、图片等）。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: {
      type: "object",
      required: ["pageId", "widget"],
      additionalProperties: false,
      properties: {
        pageId: id("页面 ID"),
        widget: {
          type: "object",
          required: ["type"],
          properties: {
            type: { type: "string", enum: [...UI_WIDGET_TYPES] },
            name: str("控件名称", { maxLength: 64 }),
            ...widgetGeometry,
            text: { type: "string", description: "显示文字（写入 props.text）" },
            props: { type: "object" },
            style: { type: "object" },
          },
        },
      },
    },
    result: "proposedPatch: [ui.add_widget]，返回新控件 ID",
    safety: propose(["控件必须位于页面范围内；越界时给出警告"]),
  },
  {
    name: "ui_update_widget",
    title: "修改屏幕控件",
    description: "修改控件属性（文字、颜色、尺寸、可见性等）。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: {
      type: "object",
      required: ["widgetId", "patch"],
      additionalProperties: false,
      properties: {
        widgetId: id("控件 ID"),
        patch: { type: "object", description: "Partial<UiWidget>，不允许修改 id/pageId" },
      },
    },
    result: "proposedPatch: [ui.update_widget]",
    safety: propose(),
  },
  {
    name: "ui_move_widget",
    title: "移动/缩放屏幕控件",
    description: "移动控件位置或调整大小。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: {
      type: "object",
      required: ["widgetId"],
      additionalProperties: false,
      properties: { widgetId: id("控件 ID"), ...widgetGeometry },
    },
    result: "proposedPatch: [ui.update_widget]",
    safety: propose(),
  },
  {
    name: "ui_remove_widget",
    title: "删除屏幕控件",
    description: "删除控件。",
    kind: "propose",
    owner: ["architecture", "ui"],
    inputSchema: { type: "object", required: ["widgetId"], additionalProperties: false, properties: { widgetId: id("控件 ID") } },
    result: "proposedPatch: [ui.remove_widget]",
    safety: propose(["若有事件脚本引用该控件，预览中提示"]),
  },
  {
    name: "ui_set_binding",
    title: "绑定控件属性到变量",
    description: "把控件属性绑定到统一变量；variableId 为 null 表示解除绑定。",
    kind: "propose",
    owner: ["architecture", "ui", "blocks"],
    inputSchema: {
      type: "object",
      required: ["widgetId", "property"],
      additionalProperties: false,
      properties: {
        widgetId: id("控件 ID"),
        property: str("控件属性，如 text、value"),
        variableId: { type: ["string", "null"], description: "变量 ID（即 VM 舞台变量 ID），null 解除绑定" },
      },
    },
    result: "proposedPatch: [ui.set_binding]",
    safety: propose(),
  },
  {
    name: "variable_create",
    title: "新建变量",
    description: "新建统一变量（屏幕与积木共用）。",
    kind: "propose",
    owner: ["architecture", "blocks"],
    inputSchema: {
      type: "object",
      required: ["name", "type"],
      additionalProperties: false,
      properties: {
        name: str("变量名", { maxLength: 64 }),
        type: { type: "string", enum: ["bool", "int32", "float32", "string", "color"] },
        initialValue: { type: ["number", "string", "boolean"] },
      },
    },
    result: "proposedPatch: [logic.add_variable]",
    safety: propose(["变量名不可重复"]),
  },
  {
    name: "variable_update",
    title: "修改变量",
    description: "修改变量名称、类型或初始值。",
    kind: "propose",
    owner: ["architecture", "blocks"],
    inputSchema: {
      type: "object",
      required: ["variableId", "patch"],
      additionalProperties: false,
      properties: {
        variableId: id("变量 ID"),
        patch: { type: "object", properties: { name: str("变量名"), initialValue: { type: ["number", "string", "boolean"] } } },
      },
    },
    result: "proposedPatch: [logic.update_variable]",
    safety: propose(),
  },
  {
    name: "variable_delete",
    title: "删除变量",
    description: "删除变量。被积木或绑定引用时预览中提示影响范围。",
    kind: "propose",
    owner: ["architecture", "blocks"],
    inputSchema: { type: "object", required: ["variableId"], additionalProperties: false, properties: { variableId: id("变量 ID") } },
    result: "proposedPatch: [logic.remove_variable]",
    safety: propose(["删除前分析引用影响"]),
  },
  {
    name: "blocks_insert_script",
    title: "添加积木脚本",
    description: "在舞台目标中插入一段脚本（sb3 BlockScript 格式）。",
    kind: "propose",
    owner: ["architecture", "blocks"],
    inputSchema: { type: "object", required: ["script"], additionalProperties: false, properties: { script } },
    result: "proposedPatch: [logic.insert_script]",
    safety: propose(["opcode 必须存在于积木目录；积木 ID 不可与现有重复"]),
  },
  {
    name: "blocks_replace_script",
    title: "替换积木脚本",
    description: "用新脚本替换以 rootId 为根的脚本。",
    kind: "propose",
    owner: ["architecture", "blocks"],
    inputSchema: {
      type: "object",
      required: ["rootId", "script"],
      additionalProperties: false,
      properties: { rootId: id("原脚本根积木 ID"), script },
    },
    result: "proposedPatch: [logic.replace_script]",
    safety: propose(),
  },
  {
    name: "blocks_delete_script",
    title: "删除积木脚本",
    description: "删除以 rootId 为根的整段脚本。",
    kind: "propose",
    owner: ["architecture", "blocks"],
    inputSchema: { type: "object", required: ["rootId"], additionalProperties: false, properties: { rootId: id("脚本根积木 ID") } },
    result: "proposedPatch: [logic.remove_script]",
    safety: propose(),
  },
  {
    name: "blocks_create_event_script",
    title: "为控件/页面创建事件脚本",
    description: "为控件或页面事件创建帽子脚本（如 当按钮被点击）。",
    kind: "propose",
    owner: ["blocks"],
    inputSchema: {
      type: "object",
      required: ["sourceId", "eventType"],
      additionalProperties: false,
      properties: {
        sourceId: id("控件或页面 ID"),
        eventType: str("事件类型，如 click、change、load"),
      },
    },
    result: "proposedPatch（由 VmBridge.createEventScript 生成的脚本转换而来）",
    safety: propose(),
  },
  {
    name: "hardware_update_display",
    title: "修改屏幕/ST7789 配置",
    description: "修改显示屏配置：驱动 IC、分辨率、旋转、颜色格式、接口引脚等。",
    kind: "propose",
    owner: ["architecture", "build"],
    inputSchema: {
      type: "object",
      required: ["patch"],
      additionalProperties: false,
      properties: {
        patch: {
          type: "object",
          additionalProperties: false,
          properties: {
            driverIc: str("驱动 IC，如 ST7789"),
            width: num("宽", { minimum: 1 }),
            height: num("高", { minimum: 1 }),
            rotation: { type: "number", enum: [0, 90, 180, 270] },
            interface: { type: "string", enum: ["SPI", "I8080", "QSPI", "I2C"] },
            invertColors: { type: "boolean" },
            pins: { type: "object", description: "信号名 -> GPIO 编号，如 {scl: 12, sda: 11, cs: 10, dc: 9, rst: 8, bl: 7}" },
          },
        },
      },
    },
    result: "proposedPatch: [hardware.update_display]",
    safety: propose(["应用前检查 GPIO 冲突与 ESP32-S3 保留引脚（如 Octal PSRAM 占用的 GPIO33-37）"]),
  },
  {
    name: "hardware_set_pin",
    title: "配置 GPIO 引脚",
    description: "新增或修改一个引脚分配。",
    kind: "propose",
    owner: ["architecture", "build"],
    inputSchema: {
      type: "object",
      required: ["pin"],
      additionalProperties: false,
      properties: {
        pin: {
          type: "object",
          required: ["gpio"],
          properties: { id: id("引脚分配 ID"), gpio: { type: "integer", minimum: 0, maximum: 48 }, signal: str("信号名"), mode: str("模式") },
        },
      },
    },
    result: "proposedPatch: [hardware.upsert_pin]",
    safety: propose(["GPIO 冲突时拒绝并给出建议引脚"]),
  },
  {
    name: "hardware_remove_pin",
    title: "移除 GPIO 引脚分配",
    description: "移除一个引脚分配。",
    kind: "propose",
    owner: ["architecture", "build"],
    inputSchema: { type: "object", required: ["pinId"], additionalProperties: false, properties: { pinId: id("引脚分配 ID") } },
    result: "proposedPatch: [hardware.remove_pin]",
    safety: propose(),
  },
  {
    name: "hardware_upsert_peripheral",
    title: "配置外设",
    description: "新增或修改外设配置（电机、传感器、蜂鸣器等）。",
    kind: "propose",
    owner: ["architecture", "build"],
    inputSchema: {
      type: "object",
      required: ["peripheral"],
      additionalProperties: false,
      properties: { peripheral: { type: "object", required: ["id"], properties: { id: id("外设 ID") } } },
    },
    result: "proposedPatch: [hardware.upsert_peripheral]",
    safety: propose(),
  },
  {
    name: "hardware_upsert_bus",
    title: "配置总线",
    description: "新增或修改总线配置（SPI/I2C/UART）。",
    kind: "propose",
    owner: ["architecture", "build"],
    inputSchema: {
      type: "object",
      required: ["bus"],
      additionalProperties: false,
      properties: { bus: { type: "object", required: ["id"], properties: { id: id("总线 ID") } } },
    },
    result: "proposedPatch: [hardware.upsert_bus]",
    safety: propose(),
  },
  {
    name: "user_code_upsert",
    title: "编写/修改 user/ 自定义 C/C++ 代码",
    description: "新增或修改 user/ 目录下的自定义 C/C++ 文件。禁止写入 generated/。",
    kind: "propose",
    owner: ["architecture"],
    inputSchema: {
      type: "object",
      required: ["filePath", "content"],
      additionalProperties: false,
      properties: {
        codeNodeId: id("已有代码节点 ID（修改时提供）"),
        filePath: str("相对 user/ 的路径，如 user/motor.c", { pattern: "^(user/)?[A-Za-z0-9_./-]+\\.(c|cpp|cc|h|hpp)$" }),
        language: { type: "string", enum: ["c", "cpp"] },
        content: { type: "string", maxLength: 200000 },
      },
    },
    result: "proposedPatch: [user.upsert_custom_code_node]",
    safety: propose(["严守 generated/ 与 user/ 隔离", "覆盖已有用户代码时必须二次确认，并展示 diff"]),
  },
  {
    name: "user_code_remove",
    title: "删除 user/ 自定义代码",
    description: "删除 user/ 下的自定义代码节点。",
    kind: "propose",
    owner: ["architecture"],
    inputSchema: { type: "object", required: ["codeNodeId"], additionalProperties: false, properties: { codeNodeId: id("代码节点 ID") } },
    result: "proposedPatch: [user.remove_custom_code_node]",
    safety: propose(["删除需二次确认"]),
  },
  {
    name: "build_compile",
    title: "编译项目",
    description: "生成固件工程并编译（不烧录）。",
    kind: "job",
    owner: ["architecture", "build"],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { mode: { type: "string", enum: ["debug", "release"] } },
    },
    result: "{ jobId }，结果经 toolchain.done 事件返回",
    safety: { requiresPreview: false, requiresConfirmation: true, undoable: false, notes: ["编译不修改项目模型", "AI 不得自动烧录固件"] },
  },
  {
    name: "build_read_errors",
    title: "读取编译错误",
    description: "读取最近一次编译的诊断信息（错误、警告、文件与行号）。",
    kind: "read",
    owner: ["build"],
    inputSchema: { type: "object", additionalProperties: false, properties: { jobId: id("编译任务 ID，省略为最近一次") } },
    result: "{ diagnostics: Diagnostic[], logTail: string[] }",
    safety: readOnly,
  },
  {
    name: "device_read_serial_log",
    title: "读取串口日志",
    description: "读取最近的串口输出。",
    kind: "read",
    owner: ["device"],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { maxLines: { type: "integer", minimum: 1, maximum: 2000 } },
    },
    result: "{ lines: string[] }",
    safety: readOnly,
  },
  {
    name: "history_undo",
    title: "撤销",
    description: "撤销最近一次项目变更。",
    kind: "history",
    owner: ["architecture"],
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    result: "{ undone: boolean }",
    safety: { requiresPreview: false, requiresConfirmation: true, undoable: true, notes: ["通过 core.undo() 走统一撤销栈"] },
  },
  {
    name: "history_redo",
    title: "重做",
    description: "重做最近一次撤销的变更。",
    kind: "history",
    owner: ["architecture"],
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
    result: "{ redone: boolean }",
    safety: { requiresPreview: false, requiresConfirmation: true, undoable: true, notes: ["通过 core.redo() 走统一撤销栈"] },
  },
];

export function getAiToolDefinition(name: string): AiToolDefinition | undefined {
  return AI_TOOL_DEFINITIONS.find((t) => t.name === name);
}

/** 转换为 OpenAI 兼容 tools / Anthropic tools 通用的函数描述。 */
export function toProviderToolSpecs(): Array<{ name: string; description: string; parameters: JsonSchema }> {
  return AI_TOOL_DEFINITIONS.map((t) => ({ name: t.name, description: `${t.title}：${t.description}`, parameters: t.inputSchema }));
}
