import { isValidObjectId, ObjectIdRegistry } from "./ids.js";
import { PROJECT_SCHEMA_VERSION, type NexoraProject } from "./schema.js";
import { isValidCIdentifier, validateVariableValue } from "./variables.js";

/**
 * 项目模型结构校验与领域规则检查
 * 包含：唯一对象 ID、页面与控件边界、显示配置、ESP32-S3 引脚冲突/保留引脚、C 标识符、变量值类型等。
 */

export type DiagnosticSeverity = "error" | "warning" | "info";

export interface ProjectDiagnostic {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  targetId?: string;
  targetKind?: string;
  path?: string;
  suggestion?: string;
}

export interface ValidationReport {
  valid: boolean;
  errorCount: number;
  warningCount: number;
  diagnostics: ProjectDiagnostic[];
}

/** ESP32-S3 芯片有效 GPIO 范围：0~48（部分封装不含 22~25） */
export const ESP32_S3_MAX_GPIO = 48;
/** SPI Flash / Octal PSRAM 常用保留引脚 */
export const ESP32_S3_RESERVED_FLASH_GPIOS = new Set([26, 27, 28, 29, 30, 31, 32]);
/** ESP32-S3 启动绑带引脚 */
export const ESP32_S3_STRAPPING_GPIOS = new Set([0, 3, 45, 46]);
/** ESP32-S3 原生 USB D-/D+ 引脚 */
export const ESP32_S3_USB_GPIOS = new Set([19, 20]);

export function validateProjectModel(project: NexoraProject): ValidationReport {
  const diagnostics: ProjectDiagnostic[] = [];
  const registry = new ObjectIdRegistry();

  const registerId = (id: string, kind: string, path: string) => {
    const res = registry.register(id);
    if (!res.ok) {
      diagnostics.push({
        code: res.reason === "duplicate" ? "ID_DUPLICATE" : "ID_INVALID_FORMAT",
        severity: "error",
        message:
          res.reason === "duplicate"
            ? `检测到重复的对象 ID: "${id}" (${kind})`
            : `对象 ID "${id}" 格式不合法 (${kind})`,
        targetId: id,
        targetKind: kind,
        path,
      });
    }
  };

  // 1. 元数据与版本检查
  if (!project.meta.name || project.meta.name.trim().length === 0) {
    diagnostics.push({
      code: "META_NAME_EMPTY",
      severity: "error",
      message: "项目名称不能为空",
      path: "meta.name",
    });
  }
  if (project.meta.schemaVersion !== PROJECT_SCHEMA_VERSION) {
    diagnostics.push({
      code: "SCHEMA_VERSION_MISMATCH",
      severity: "warning",
      message: `项目模型版本为 ${project.meta.schemaVersion}，当前引擎期望 ${PROJECT_SCHEMA_VERSION}`,
      path: "meta.schemaVersion",
      suggestion: "请先执行 migrateProjectModel() 升级项目模型",
    });
  }

  // 安全检查：确保 project.json 元数据中未误写明文 AI API Key
  const metaRecord = project.meta as unknown as Record<string, unknown>;
  if ("apiKey" in metaRecord || "aiApiKey" in metaRecord) {
    diagnostics.push({
      code: "SECURITY_PLAINTEXT_API_KEY",
      severity: "error",
      message: "严禁在项目元数据中存储明文 AI API Key",
      path: "meta",
    });
  }

  // 2. 屏幕配置校验
  const display = project.hardware.display;
  if (!display || display.width <= 0 || display.height <= 0) {
    diagnostics.push({
      code: "DISPLAY_INVALID_RESOLUTION",
      severity: "error",
      message: "屏幕分辨率必须为正整数",
      path: "hardware.display",
    });
  }
  if (display && display.interface === "SPI") {
    if (!display.spi) {
      diagnostics.push({
        code: "DISPLAY_SPI_CONFIG_MISSING",
        severity: "error",
        message: "SPI 接口屏幕缺少 hardware.display.spi 配置",
        path: "hardware.display.spi",
      });
    } else if (display.spi.freqHz <= 0 || display.spi.freqHz > 80_000_000) {
      diagnostics.push({
        code: "DISPLAY_SPI_FREQ_INVALID",
        severity: "warning",
        message: `SPI 频率 ${display.spi.freqHz} Hz 超出常规范围 (1Hz ~ 80MHz)`,
        path: "hardware.display.spi.freqHz",
      });
    }
  }

  // 3. 引脚分配与 ESP32-S3 GPIO 冲突检查
  const gpioUsage = new Map<number, string[]>();
  for (const pin of project.hardware.pins) {
    registerId(pin.id, "pin", `hardware.pins[${pin.id}]`);
    if (!Number.isInteger(pin.gpio) || pin.gpio < 0 || pin.gpio > ESP32_S3_MAX_GPIO) {
      diagnostics.push({
        code: "GPIO_OUT_OF_RANGE",
        severity: "error",
        message: `引脚 ${pin.label} 的 GPIO 编号 ${pin.gpio} 超出有效范围 (0~${ESP32_S3_MAX_GPIO})`,
        targetId: pin.id,
        targetKind: "pin",
        path: `hardware.pins[${pin.id}].gpio`,
      });
      continue;
    }

    const list = gpioUsage.get(pin.gpio) ?? [];
    list.push(pin.id);
    gpioUsage.set(pin.gpio, list);

    if (project.hardware.board.chip === "esp32s3") {
      if (ESP32_S3_RESERVED_FLASH_GPIOS.has(pin.gpio)) {
        diagnostics.push({
          code: "GPIO_RESERVED_FLASH_PSRAM",
          severity: pin.riskAcknowledged ? "warning" : "error",
          message: `GPIO${pin.gpio} (${pin.label}) 为 ESP32-S3 SPI Flash/PSRAM 保留引脚，禁止常规外设使用`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
          suggestion: "请更换至空闲 GPIO（如 GPIO4~18、GPIO21、GPIO38~42）",
        });
      }
      if (ESP32_S3_STRAPPING_GPIOS.has(pin.gpio)) {
        diagnostics.push({
          code: "GPIO_STRAPPING_PIN",
          severity: "warning",
          message: `GPIO${pin.gpio} (${pin.label}) 为 ESP32-S3 启动绑带脚，外部上下拉可能影响启动模式`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
        });
      }
      if (
        ESP32_S3_USB_GPIOS.has(pin.gpio) &&
        (project.hardware.board.usbConnection === "native_usb" ||
          project.hardware.board.usbConnection === "both")
      ) {
        diagnostics.push({
          code: "GPIO_NATIVE_USB_CONFLICT",
          severity: pin.riskAcknowledged ? "warning" : "error",
          message: `GPIO${pin.gpio} (${pin.label}) 与 ESP32-S3 原生 USB (D-/D+) 冲突`,
          targetId: pin.id,
          targetKind: "pin",
          path: `hardware.pins[${pin.id}].gpio`,
        });
      }
    }
  }

  for (const [gpio, pinIds] of gpioUsage.entries()) {
    if (pinIds.length > 1) {
      diagnostics.push({
        code: "GPIO_DUPLICATE_ASSIGNMENT",
        severity: "error",
        message: `GPIO${gpio} 被重复分配给多个对象: ${pinIds.join(", ")}`,
        targetId: pinIds[0],
        targetKind: "pin",
        path: "hardware.pins",
        suggestion: "请在硬件配置中为冲突外设重新分配不重复的 GPIO",
      });
    }
  }

  for (const bus of project.hardware.buses) {
    registerId(bus.id, "bus", `hardware.buses[${bus.id}]`);
  }
  for (const periph of project.hardware.peripherals) {
    registerId(periph.id, "peripheral", `hardware.peripherals[${periph.id}]`);
  }

  // 4. UI 页面、控件与样式校验
  if (project.ui.pages.length === 0) {
    diagnostics.push({
      code: "UI_NO_PAGES",
      severity: "error",
      message: "项目至少需要包含一个 UI 页面",
      path: "ui.pages",
    });
  }

  let entryPageCount = 0;
  for (const style of project.ui.styles) {
    registerId(style.id, "style", `ui.styles[${style.id}]`);
  }

  for (const page of project.ui.pages) {
    registerId(page.id, "page", `ui.pages[${page.id}]`);
    if (page.isEntryPage) {
      entryPageCount += 1;
    }
    if (page.width <= 0 || page.height <= 0) {
      diagnostics.push({
        code: "UI_PAGE_INVALID_SIZE",
        severity: "error",
        message: `页面 "${page.name}" 尺寸 (${page.width}×${page.height}) 必须大于 0`,
        targetId: page.id,
        targetKind: "page",
        path: `ui.pages[${page.id}]`,
      });
    }
    for (const widget of page.widgets) {
      registerId(widget.id, "widget", `ui.pages[${page.id}].widgets[${widget.id}]`);
      if (widget.pageId !== page.id) {
        diagnostics.push({
          code: "UI_WIDGET_PAGE_MISMATCH",
          severity: "error",
          message: `控件 "${widget.name}" 的 pageId (${widget.pageId}) 与所属页面 (${page.id}) 不一致`,
          targetId: widget.id,
          targetKind: "widget",
          path: `ui.pages[${page.id}].widgets[${widget.id}].pageId`,
        });
      }
      if (widget.width <= 0 || widget.height <= 0) {
        diagnostics.push({
          code: "UI_WIDGET_INVALID_SIZE",
          severity: "error",
          message: `控件 "${widget.name}" 宽高必须为正数 (${widget.width}×${widget.height})`,
          targetId: widget.id,
          targetKind: "widget",
          path: `ui.pages[${page.id}].widgets[${widget.id}]`,
        });
      }
      if (
        widget.x < 0 ||
        widget.y < 0 ||
        widget.x + widget.width > page.width ||
        widget.y + widget.height > page.height
      ) {
        diagnostics.push({
          code: "UI_WIDGET_OUT_OF_BOUNDS",
          severity: "warning",
          message: `控件 "${widget.name}" 超出页面 "${page.name}" 边界 (${page.width}×${page.height})`,
          targetId: widget.id,
          targetKind: "widget",
          path: `ui.pages[${page.id}].widgets[${widget.id}]`,
        });
      }
    }
  }

  if (project.ui.pages.length > 0 && entryPageCount !== 1) {
    diagnostics.push({
      code: "UI_ENTRY_PAGE_COUNT",
      severity: "warning",
      message: `入口页面数量应为 1，当前为 ${entryPageCount}`,
      path: "ui.pages",
    });
  }

  // 5. 统一变量、函数、事件与 IR 校验
  const usedCSymbols = new Set<string>();
  for (const variable of project.logic.variables) {
    registerId(variable.id, "variable", `logic.variables[${variable.id}]`);
    if (!isValidCIdentifier(variable.cSymbol)) {
      diagnostics.push({
        code: "VAR_INVALID_C_SYMBOL",
        severity: "error",
        message: `变量 "${variable.name}" 的 C 符号名 "${variable.cSymbol}" 不合法`,
        targetId: variable.id,
        targetKind: "variable",
        path: `logic.variables[${variable.id}].cSymbol`,
      });
    } else if (usedCSymbols.has(variable.cSymbol)) {
      diagnostics.push({
        code: "VAR_DUPLICATE_C_SYMBOL",
        severity: "error",
        message: `变量 C 符号名 "${variable.cSymbol}" 重复`,
        targetId: variable.id,
        targetKind: "variable",
        path: `logic.variables[${variable.id}].cSymbol`,
      });
    } else {
      usedCSymbols.add(variable.cSymbol);
    }

    const valCheck = validateVariableValue(variable.type, variable.initialValue, variable.enumValues);
    if (!valCheck.valid) {
      diagnostics.push({
        code: "VAR_INVALID_INITIAL_VALUE",
        severity: "error",
        message: `变量 "${variable.name}" 初始值不合法：${valCheck.reason}`,
        targetId: variable.id,
        targetKind: "variable",
        path: `logic.variables[${variable.id}].initialValue`,
      });
    }
  }

  for (const fn of project.logic.functions) {
    registerId(fn.id, "function", `logic.functions[${fn.id}]`);
    if (!isValidCIdentifier(fn.cSymbol)) {
      diagnostics.push({
        code: "FN_INVALID_C_SYMBOL",
        severity: "error",
        message: `函数 "${fn.name}" 的 C 符号名 "${fn.cSymbol}" 不合法`,
        targetId: fn.id,
        targetKind: "function",
        path: `logic.functions[${fn.id}].cSymbol`,
      });
    }
  }

  for (const ev of project.logic.events) {
    registerId(ev.id, "event", `logic.events[${ev.id}]`);
    if (ev.eventType === "onTimer" && (!ev.intervalMs || ev.intervalMs <= 0)) {
      diagnostics.push({
        code: "EVENT_TIMER_INVALID_INTERVAL",
        severity: "error",
        message: `定时事件 "${ev.name}" 必须配置大于 0 的 intervalMs`,
        targetId: ev.id,
        targetKind: "event",
        path: `logic.events[${ev.id}].intervalMs`,
      });
    }
    if (ev.handlerKind === "custom_c_function" && !ev.functionId && !ev.customCSymbol) {
      diagnostics.push({
        code: "EVENT_HANDLER_MISSING",
        severity: "error",
        message: `事件 "${ev.name}" 选择了 custom_c_function 但未指定 functionId 或 customCSymbol`,
        targetId: ev.id,
        targetKind: "event",
        path: `logic.events[${ev.id}]`,
      });
    }
  }

  for (const node of project.logic.ir.nodes) {
    registerId(node.id, "ir_node", `logic.ir.nodes[${node.id}]`);
  }

  // 6. 资源与用户代码节点校验
  for (const asset of project.assets.entries) {
    registerId(asset.id, "asset", `assets.entries[${asset.id}]`);
    if (!asset.relativePath || asset.relativePath.includes("..")) {
      diagnostics.push({
        code: "ASSET_INVALID_PATH",
        severity: "error",
        message: `资源 "${asset.name}" 路径 "${asset.relativePath}" 不合法`,
        targetId: asset.id,
        targetKind: "asset",
        path: `assets.entries[${asset.id}].relativePath`,
      });
    }
  }

  for (const codeNode of project.user.customNodes) {
    registerId(codeNode.id, "code_node", `user.customNodes[${codeNode.id}]`);
    if (!codeNode.filePath || codeNode.filePath.includes("..") || codeNode.filePath.startsWith("/")) {
      diagnostics.push({
        code: "USER_CODE_INVALID_PATH",
        severity: "error",
        message: `用户代码节点 "${codeNode.name}" 路径 "${codeNode.filePath}" 必须为 user/ 下的安全相对路径`,
        targetId: codeNode.id,
        targetKind: "code_node",
        path: `user.customNodes[${codeNode.id}].filePath`,
      });
    }
    if (!isValidObjectId(codeNode.id, "code")) {
      diagnostics.push({
        code: "USER_CODE_INVALID_ID_PREFIX",
        severity: "error",
        message: `用户代码节点 ID "${codeNode.id}" 必须以 code_ 开头`,
        targetId: codeNode.id,
        targetKind: "code_node",
      });
    }
  }

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;

  return {
    valid: errorCount === 0,
    errorCount,
    warningCount,
    diagnostics,
  };
}
