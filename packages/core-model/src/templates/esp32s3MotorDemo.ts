import {
  PROJECT_SCHEMA_VERSION,
  type NexoraProject,
} from "../schema.js";

/**
 * 首期基准演示工程模板：
 * ESP32-S3 + 2.0 英寸 ST7789 240×320 SPI 屏幕 + 电机 GPIO 控制演示工程
 * 对应需求第 1.3 节与第 18.1 节。
 */

export const ESP32S3_ST7789_MOTOR_DEMO_TEMPLATE_ID = "template_esp32s3_st7789_motor_demo" as const;

export function createEsp32S3MotorDemoProject(overrides?: {
  projectName?: string;
  projectId?: string;
}): NexoraProject {
  const now = "2026-12-28T00:00:00.000Z";

  return {
    meta: {
      id: overrides?.projectId ?? "proj_esp32s3_st7789_motor_demo",
      name: overrides?.projectName ?? "ESP32-S3 ST7789 电机控制演示工程",
      description:
        "首期基准演示工程：ESP32-S3 + 2.0 英寸 ST7789 240×320 SPI 屏幕，包含主页面、启动/停止按钮、状态文字、运行指示灯与电机 GPIO 控制逻辑。",
      schemaVersion: PROJECT_SCHEMA_VERSION,
      createdAt: now,
      updatedAt: now,
      targetMcuId: "mcu_esp32s3",
      displayProfileId: "disp_st7789_240x320_spi_2in",
      activeMode: "design",
      toolchain: {
        espIdfVersion: "5.3.1",
        lvglVersion: "9.2.0",
      },
      settings: {
        autoSave: true,
        gridSize: 8,
        snapToGrid: true,
        defaultTheme: "dark",
      },
    },
    hardware: {
      board: {
        mcuId: "mcu_esp32s3",
        chip: "esp32s3",
        boardName: "ESP32-S3-DevKitC-1 (N16R8)",
        flashSizeMB: 16,
        psramMode: "octal",
        cpuFreqMHz: 240,
        usbConnection: "both",
        sdkconfigOverrides: {
          CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240: true,
          CONFIG_SPIRAM: true,
          CONFIG_LV_COLOR_DEPTH_16: true,
        },
      },
      display: {
        profileId: "disp_st7789_240x320_spi_2in",
        vendor: "Generic",
        model: "2.0 inch TFT ST7789 SPI",
        sizeInch: 2.0,
        width: 240,
        height: 320,
        driverIc: "ST7789",
        interface: "SPI",
        rotation: 0,
        colorFormat: "RGB565",
        colorOrder: "RGB",
        invertColors: true,
        spi: {
          busId: "bus_spi2_display",
          freqHz: 40_000_000,
          pins: {
            sclk: "pin_spi2_sclk",
            mosi: "pin_spi2_mosi",
            cs: "pin_disp_cs",
            dc: "pin_disp_dc",
            rst: "pin_disp_rst",
            bl: "pin_disp_bl",
          },
        },
        bufferLines: 40,
        doubleBuffer: true,
      },
      pins: [
        {
          id: "pin_spi2_sclk",
          gpio: 12,
          label: "LCD_SCLK",
          mode: "spi",
          pull: "none",
          ownerId: "bus_spi2_display",
          ownerKind: "bus",
        },
        {
          id: "pin_spi2_mosi",
          gpio: 11,
          label: "LCD_MOSI",
          mode: "spi",
          pull: "none",
          ownerId: "bus_spi2_display",
          ownerKind: "bus",
        },
        {
          id: "pin_disp_cs",
          gpio: 10,
          label: "LCD_CS",
          mode: "output",
          pull: "none",
          ownerId: "disp_st7789_240x320_spi_2in",
          ownerKind: "display",
        },
        {
          id: "pin_disp_dc",
          gpio: 9,
          label: "LCD_DC",
          mode: "output",
          pull: "none",
          ownerId: "disp_st7789_240x320_spi_2in",
          ownerKind: "display",
        },
        {
          id: "pin_disp_rst",
          gpio: 14,
          label: "LCD_RST",
          mode: "output",
          pull: "none",
          ownerId: "disp_st7789_240x320_spi_2in",
          ownerKind: "display",
        },
        {
          id: "pin_disp_bl",
          gpio: 21,
          label: "LCD_BL",
          mode: "output",
          pull: "none",
          ownerId: "disp_st7789_240x320_spi_2in",
          ownerKind: "display",
        },
        {
          id: "pin_motor_ctrl",
          gpio: 5,
          label: "MOTOR_CTRL",
          mode: "output",
          pull: "down",
          ownerId: "periph_motor_ctrl",
          ownerKind: "peripheral",
          notes: "电机启停控制高电平有效",
        },
      ],
      buses: [
        {
          id: "bus_spi2_display",
          name: "SPI2 Display Bus",
          kind: "SPI",
          host: "SPI2_HOST",
          pinIds: ["pin_spi2_sclk", "pin_spi2_mosi"],
          params: {
            maxTransferBytes: 19200,
            dmaEnabled: true,
          },
        },
      ],
      peripherals: [
        {
          id: "periph_motor_ctrl",
          name: "直流电机控制",
          kind: "motor",
          pinIds: ["pin_motor_ctrl"],
          config: {
            activeHigh: true,
            defaultState: false,
          },
        },
      ],
    },
    ui: {
      theme: {
        name: "Nexora Industrial Dark",
        primaryColor: "#3B82F6",
        secondaryColor: "#10B981",
        backgroundColor: "#0F172A",
        surfaceColor: "#1E293B",
        textColor: "#F8FAFC",
        dangerColor: "#EF4444",
        successColor: "#22C55E",
        warningColor: "#F59E0B",
      },
      styles: [
        {
          id: "style_primary_btn",
          name: "主操作按钮样式",
          style: {
            backgroundColor: "#3B82F6",
            textColor: "#FFFFFF",
            fontSize: 18,
            fontWeight: "bold",
            borderRadius: 10,
            textAlign: "center",
          },
        },
      ],
      pages: [
        {
          id: "page_main",
          name: "主页面",
          width: 240,
          height: 320,
          backgroundColor: "#0F172A",
          layoutMode: "fixed",
          isEntryPage: true,
          order: 0,
          widgets: [
            {
              id: "widget_lbl_title",
              pageId: "page_main",
              name: "标题文字",
              type: "label",
              x: 20,
              y: 20,
              width: 200,
              height: 32,
              zIndex: 1,
              visible: true,
              locked: false,
              disabled: false,
              style: {
                textColor: "#F8FAFC",
                fontSize: 20,
                fontWeight: "bold",
                textAlign: "center",
              },
              props: {
                text: "电机控制面板",
              },
              bindings: [],
              assetRefs: [],
            },
            {
              id: "widget_led_status",
              pageId: "page_main",
              name: "运行指示灯",
              type: "led",
              x: 104,
              y: 76,
              width: 32,
              height: 32,
              zIndex: 2,
              visible: true,
              locked: false,
              disabled: false,
              style: {
                backgroundColor: "#475569",
                borderRadius: 16,
              },
              props: {
                on: false,
                onColor: "#22C55E",
                offColor: "#475569",
              },
              bindings: [
                {
                  widgetId: "widget_led_status",
                  property: "on",
                  variableId: "var_motor_running",
                  direction: "read",
                },
              ],
              assetRefs: [],
            },
            {
              id: "widget_lbl_status",
              pageId: "page_main",
              name: "电机状态文字",
              type: "label",
              x: 24,
              y: 128,
              width: 192,
              height: 36,
              zIndex: 3,
              visible: true,
              locked: false,
              disabled: false,
              style: {
                backgroundColor: "#1E293B",
                textColor: "#E2E8F0",
                fontSize: 16,
                textAlign: "center",
                borderRadius: 8,
                padding: 6,
              },
              props: {
                text: "已停止",
              },
              bindings: [],
              assetRefs: [],
            },
            {
              id: "widget_btn_start",
              pageId: "page_main",
              name: "电机启动按钮",
              type: "button",
              x: 40,
              y: 204,
              width: 160,
              height: 52,
              zIndex: 4,
              visible: true,
              locked: false,
              disabled: false,
              styleId: "style_primary_btn",
              style: {
                backgroundColor: "#3B82F6",
                textColor: "#FFFFFF",
                fontSize: 18,
                fontWeight: "bold",
                borderRadius: 10,
                textAlign: "center",
              },
              props: {
                text: "启动电机",
              },
              bindings: [],
              assetRefs: [],
            },
          ],
        },
      ],
    },
    logic: {
      variables: [
        {
          id: "var_motor_running",
          name: "电机运行状态",
          cSymbol: "g_motor_running",
          type: "bool",
          scope: "global",
          initialValue: false,
          persistent: false,
          debugWatch: true,
          description: "true 表示电机运行中，false 表示已停止",
        },
        {
          id: "var_motor_speed",
          name: "电机目标转速",
          cSymbol: "g_motor_speed",
          type: "int32",
          scope: "global",
          initialValue: 1200,
          persistent: true,
          debugWatch: true,
          description: "电机参考转速 (RPM)",
        },
      ],
      functions: [],
      events: [
        {
          id: "event_btn_start_click",
          name: "电机启动按钮点击",
          eventType: "onClick",
          sourceKind: "widget",
          sourceId: "widget_btn_start",
          handlerKind: "blockly",
          blocklyEntryBlockId: "blk_evt_btn_start_click",
          irHandlerNodeId: "ir_evt_btn_start_click",
          enabled: true,
          description: "切换电机运行状态，同步更新 GPIO5 输出、状态文字与运行指示灯",
        },
      ],
      blockly: {
        version: "1.0.0",
        workspace: {
          blocks: {
            languageVersion: 0,
            blocks: [
              {
                type: "nexora_on_widget_event",
                id: "blk_evt_btn_start_click",
                x: 40,
                y: 40,
                fields: {
                  WIDGET_ID: "widget_btn_start",
                  EVENT_TYPE: "onClick",
                },
                next: {
                  block: {
                    type: "nexora_var_toggle",
                    id: "blk_toggle_motor_var",
                    fields: {
                      VAR_ID: "var_motor_running",
                    },
                    next: {
                      block: {
                        type: "nexora_peripheral_gpio_write",
                        id: "blk_write_motor_gpio",
                        fields: {
                          PERIPH_ID: "periph_motor_ctrl",
                          VAR_ID: "var_motor_running",
                        },
                        next: {
                          block: {
                            type: "nexora_ui_set_status_by_bool",
                            id: "blk_update_status_ui",
                            fields: {
                              VAR_ID: "var_motor_running",
                              LABEL_ID: "widget_lbl_status",
                              LED_ID: "widget_led_status",
                              TRUE_TEXT: "运行中",
                              FALSE_TEXT: "已停止",
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      },
      ir: {
        version: "1.0.0",
        nodes: [
          {
            id: "ir_evt_btn_start_click",
            kind: "event_handler",
            op: "event.on_click",
            label: "当 [电机启动按钮] 被点击时",
            targetObjectId: "event_btn_start_click",
            params: {
              widgetId: "widget_btn_start",
              eventType: "onClick",
            },
            children: [
              "ir_stmt_toggle_motor",
              "ir_stmt_gpio_write_motor",
              "ir_stmt_update_lbl_status",
              "ir_stmt_update_led_status",
            ],
          },
          {
            id: "ir_stmt_toggle_motor",
            kind: "logic_statement",
            op: "var.toggle",
            label: "翻转变量 [电机运行状态]",
            targetObjectId: "var_motor_running",
            params: {},
          },
          {
            id: "ir_stmt_gpio_write_motor",
            kind: "hardware_op",
            op: "peripheral.gpio_write",
            label: "输出 [电机运行状态] 到 [直流电机控制]",
            targetObjectId: "periph_motor_ctrl",
            params: {
              valueVarId: "var_motor_running",
            },
          },
          {
            id: "ir_stmt_update_lbl_status",
            kind: "ui_op",
            op: "ui.set_text_conditional",
            label: "根据 [电机运行状态] 更新 [电机状态文字]",
            targetObjectId: "widget_lbl_status",
            params: {
              conditionVarId: "var_motor_running",
              trueText: "运行中",
              falseText: "已停止",
            },
          },
          {
            id: "ir_stmt_update_led_status",
            kind: "ui_op",
            op: "ui.set_led_state",
            label: "根据 [电机运行状态] 更新 [运行指示灯]",
            targetObjectId: "widget_led_status",
            params: {
              stateVarId: "var_motor_running",
            },
          },
        ],
        edges: [
          { from: "ir_evt_btn_start_click", to: "ir_stmt_toggle_motor", relation: "handles" },
          { from: "ir_stmt_toggle_motor", to: "ir_stmt_gpio_write_motor", relation: "next" },
          { from: "ir_stmt_gpio_write_motor", to: "ir_stmt_update_lbl_status", relation: "next" },
          { from: "ir_stmt_update_lbl_status", to: "ir_stmt_update_led_status", relation: "next" },
        ],
        sourceMap: [
          {
            irNodeId: "ir_evt_btn_start_click",
            uiObjectId: "widget_btn_start",
            blockId: "blk_evt_btn_start_click",
          },
          {
            irNodeId: "ir_stmt_toggle_motor",
            uiObjectId: "var_motor_running",
            blockId: "blk_toggle_motor_var",
          },
          {
            irNodeId: "ir_stmt_gpio_write_motor",
            uiObjectId: "periph_motor_ctrl",
            blockId: "blk_write_motor_gpio",
          },
          {
            irNodeId: "ir_stmt_update_lbl_status",
            uiObjectId: "widget_lbl_status",
            blockId: "blk_update_status_ui",
          },
          {
            irNodeId: "ir_stmt_update_led_status",
            uiObjectId: "widget_led_status",
            blockId: "blk_update_status_ui",
          },
        ],
        syncStatus: {
          lastSyncedAt: now,
          state: "synced",
          conflicts: [],
        },
      },
    },
    assets: {
      entries: [],
    },
    user: {
      customNodes: [],
    },
    generated: {
      schemaVersion: PROJECT_SCHEMA_VERSION,
      generatedAt: null,
      projectModelHash: null,
      firmwareVersion: "0.1.0",
      files: [],
    },
    debug: {
      watch: {
        variableIds: ["var_motor_running", "var_motor_speed"],
        widgetIds: ["widget_lbl_status", "widget_led_status"],
        peripheralIds: ["periph_motor_ctrl"],
      },
      session: {
        lastPort: null,
        baudRate: 115200,
        protocolVersion: 1,
        syncMode: "design_sync",
      },
    },
  };
}
