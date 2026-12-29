import type { BusConfig, NexoraProject, PinAssignment, PinId } from "@nexora/core-model";
import { emitComponentManifest, LOCKED_TOOLCHAIN } from "./toolchainLock.js";
import {
  toNumber,
  escapeCString,
  MappedCodeBuilder,
  sanitizeCIdentifier,
  type EmittedFile,
} from "./utils.js";

export const DEFAULT_PWM_FREQ_HZ = 5000;
export const DEFAULT_PWM_RESOLUTION_BITS = 10;

/** PWM 频率与分辨率只来自硬件配置：PWM 总线 params 优先，其次外设 config。 */
export function resolvePwmConfig(project: NexoraProject, pinId: string | undefined): { freqHz: number; resolutionBits: number } {
  const bus = project.hardware.buses.find((b) => b.kind === "PWM" && b.pinIds.includes(pinId as PinId));
  const per = project.hardware.peripherals.find((p) => p.pinIds[0] === pinId);
  const freq = Math.round(toNumber(bus?.params.freqHz ?? per?.config.freqHz, DEFAULT_PWM_FREQ_HZ));
  const bits = Math.round(toNumber(bus?.params.resolutionBits ?? per?.config.resolutionBits, DEFAULT_PWM_RESOLUTION_BITS));
  return {
    freqHz: Math.min(40000, Math.max(1, freq)),
    resolutionBits: Math.min(14, Math.max(1, bits)),
  };
}

interface ExtendedI2cDisplay {
  i2c?: {
    busId: string;
    address: number;
    freqHz: number;
    pins: {
      sda: PinId;
      scl: PinId;
      rst?: PinId;
    };
  };
  monochrome?: boolean;
}

function findPin(project: NexoraProject, pinId?: PinId): PinAssignment | undefined {
  if (!pinId) return undefined;
  return project.hardware.pins.find((p) => p.id === pinId);
}

function resolveI2cDisplayParams(project: NexoraProject): {
  bus?: BusConfig;
  host: string;
  address: number;
  freqHz: number;
  pinSda?: PinAssignment;
  pinScl?: PinAssignment;
  pinRst?: PinAssignment;
} {
  const ext = project.hardware.display as unknown as ExtendedI2cDisplay;
  const buses = project.hardware.buses;
  const bus =
    (ext.i2c?.busId ? buses.find((b) => b.id === ext.i2c?.busId) : undefined) ??
    buses.find(
      (b) => b.kind === "I2C" && b.params.displayProfileId === project.hardware.display.profileId
    ) ??
    buses.find((b) => b.kind === "I2C");

  const sdaPinId =
    ext.i2c?.pins.sda ??
    (typeof bus?.params.sdaPinId === "string" ? (bus.params.sdaPinId as PinId) : undefined) ??
    bus?.pinIds[0];
  const sclPinId =
    ext.i2c?.pins.scl ??
    (typeof bus?.params.sclPinId === "string" ? (bus.params.sclPinId as PinId) : undefined) ??
    bus?.pinIds[1];
  const rstPinId =
    ext.i2c?.pins.rst ??
    (typeof bus?.params.rstPinId === "string" ? (bus.params.rstPinId as PinId) : undefined);

  const address =
    ext.i2c?.address ?? (typeof bus?.params.address === "number" ? bus.params.address : 0x3c);
  const freqHz =
    ext.i2c?.freqHz ?? (typeof bus?.params.freqHz === "number" ? bus.params.freqHz : 400_000);

  return {
    bus,
    host: bus?.host ?? "I2C_NUM_0",
    address,
    freqHz,
    pinSda: findPin(project, sdaPinId),
    pinScl: findPin(project, sclPinId),
    pinRst: findPin(project, rstPinId),
  };
}

/**
 * 生成 components/nexora_bsp/*：
 * 按 display.driverIc 自动分发生成：
 * - ST7789  (SPI)
 * - ILI9341 (SPI)
 * - ST7796  (SPI)
 * - SSD1306 (I2C OLED 单色)
 * 严格从 project.hardware 读取全部引脚与参数，零硬编码 GPIO。
 */
export function emitBspComponent(project: NexoraProject): EmittedFile[] {
  const { display, buses, peripherals } = project.hardware;
  const driverIcUpper = display.driverIc.trim().toUpperCase();
  const isSsd1306 = driverIcUpper === "SSD1306";
  const isIli9341 = driverIcUpper === "ILI9341";
  const isSt7796 = driverIcUpper === "ST7796";

  const spi = display.spi;
  const spiBus = spi ? buses.find((b) => b.id === spi.busId) : undefined;
  const pinMosi = findPin(project, spi?.pins.mosi);
  const pinSclk = findPin(project, spi?.pins.sclk);
  const pinCs = findPin(project, spi?.pins.cs);
  const pinDc = findPin(project, spi?.pins.dc);
  const pinRst = findPin(project, spi?.pins.rst);
  const pinBl = findPin(project, spi?.pins.bl);

  const i2cParams = isSsd1306 ? resolveI2cDisplayParams(project) : null;

  const swapBytes =
    spiBus?.params.swapBytes === false || spiBus?.params.byteOrder === "little_endian" ? 0 : 1;
  const colorOrderBgr = display.colorOrder === "BGR" ? 1 : 0;
  const invertColors = display.invertColors ? 1 : 0;
  const colorDepth = isSsd1306 ? 1 : display.colorFormat === "RGB888" ? 24 : 16;

  const touch = display.touch;
  const touchBus = touch?.busId ? buses.find((b) => b.id === touch.busId) : undefined;
  const touchInt = findPin(project, touch?.intPinId);
  const touchRst = findPin(project, touch?.rstPinId);

  const cmakeContent = [
    "idf_component_register(",
    '    SRCS "nexora_bsp.c"',
    '    INCLUDE_DIRS "include"',
    "    REQUIRES driver esp_lcd esp_timer esp_adc",
    ")",
    "",
  ].join("\n");

  const headerPath = "firmware/components/nexora_bsp/include/nexora_bsp.h";
  const hb = new MappedCodeBuilder(headerPath);
  hb.line("#pragma once");
  hb.line("#include <stdbool.h>");
  hb.line("#include <stdint.h>");
  hb.line('#include "esp_err.h"');
  hb.line('#include "lvgl.h"');
  hb.line("");
  hb.line("/* Auto-generated by @nexora/codegen-espidf — DO NOT EDIT IN generated/ */");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line('extern "C" {');
  hb.line("#endif");
  hb.line("");
  hb.line(`#define NEXORA_TARGET_CHIP            "${escapeCString(project.hardware.board.chip)}"`);
  hb.line(`#define NEXORA_BOARD_NAME             "${escapeCString(project.hardware.board.boardName)}"`);
  hb.line(`#define NEXORA_DISP_DRIVER_IC         "${escapeCString(display.driverIc)}"`);
  if (isSsd1306) {
    hb.line("#define NEXORA_DISP_DRIVER_SSD1306    (1)");
    hb.line("#define NEXORA_DISP_MONOCHROME        (1)");
  } else if (isIli9341) {
    hb.line("#define NEXORA_DISP_DRIVER_ILI9341    (1)");
    hb.line("#define NEXORA_DISP_MONOCHROME        (0)");
  } else if (isSt7796) {
    hb.line("#define NEXORA_DISP_DRIVER_ST7796     (1)");
    hb.line("#define NEXORA_DISP_MONOCHROME        (0)");
  } else {
    hb.line("#define NEXORA_DISP_DRIVER_ST7789     (1)");
    hb.line("#define NEXORA_DISP_MONOCHROME        (0)");
  }
  hb.line(`#define NEXORA_DISP_HOR_RES           (${display.width})`);
  hb.line(`#define NEXORA_DISP_VER_RES           (${display.height})`);
  hb.line(`#define NEXORA_DISP_ROTATION          (${display.rotation})`);
  hb.line(`#define NEXORA_DISP_COLOR_DEPTH       (${colorDepth})`);
  hb.line(`#define NEXORA_DISP_COLOR_ORDER_BGR   (${colorOrderBgr})`);
  hb.line(`#define NEXORA_DISP_SWAP_BYTES        (${swapBytes})`);
  hb.line(`#define NEXORA_DISP_INVERT_COLORS     (${invertColors})`);
  hb.line(`#define NEXORA_DISP_BUFFER_LINES      (${display.bufferLines})`);
  hb.line(`#define NEXORA_DISP_DOUBLE_BUFFER     (${display.doubleBuffer ? 1 : 0})`);

  const emitPinMacro = (macro: string, pin: PinAssignment | undefined) => {
    if (pin) {
      hb.block({ pinId: pin.id, gpio: pin.gpio, symbol: macro }, () => {
        hb.line(`#define ${macro} (${pin.gpio})`);
      });
    } else {
      hb.line(`#define ${macro} (-1)`);
    }
  };

  if (isSsd1306 && i2cParams) {
    hb.line(`#define NEXORA_DISP_I2C_HOST          ${i2cParams.host}`);
    hb.line(`#define NEXORA_DISP_I2C_ADDR          (0x${i2cParams.address.toString(16).toUpperCase()})`);
    hb.line(`#define NEXORA_DISP_I2C_FREQ_HZ       (${i2cParams.freqHz})`);
    hb.line("");
    emitPinMacro("NEXORA_DISP_PIN_SDA", i2cParams.pinSda);
    emitPinMacro("NEXORA_DISP_PIN_SCL", i2cParams.pinScl);
    emitPinMacro("NEXORA_DISP_PIN_RST", i2cParams.pinRst);
    hb.line("#define NEXORA_DISP_PIN_BL (-1)");
  } else {
    hb.line(`#define NEXORA_DISP_SPI_HOST          ${spiBus?.host ?? "SPI2_HOST"}`);
    hb.line(`#define NEXORA_DISP_SPI_FREQ_HZ       (${spi?.freqHz ?? 40_000_000})`);
    hb.line("");
    emitPinMacro("NEXORA_DISP_PIN_MOSI", pinMosi);
    emitPinMacro("NEXORA_DISP_PIN_SCLK", pinSclk);
    emitPinMacro("NEXORA_DISP_PIN_CS", pinCs);
    emitPinMacro("NEXORA_DISP_PIN_DC", pinDc);
    emitPinMacro("NEXORA_DISP_PIN_RST", pinRst);
    emitPinMacro("NEXORA_DISP_PIN_BL", pinBl);
  }
  hb.line("");

  hb.line(`#define NEXORA_TOUCH_ENABLED          (${touch?.enabled ? 1 : 0})`);
  hb.line(`#define NEXORA_TOUCH_CONTROLLER       "${escapeCString(touch?.controller ?? "none")}"`);
  hb.line(`#define NEXORA_TOUCH_BUS_HOST         "${escapeCString(touchBus?.host ?? "NONE")}"`);
  emitPinMacro("NEXORA_TOUCH_PIN_INT", touchInt);
  emitPinMacro("NEXORA_TOUCH_PIN_RST", touchRst);
  hb.line(`#define NEXORA_TOUCH_SWAP_XY          (${touch?.swapXY ? 1 : 0})`);
  hb.line(`#define NEXORA_TOUCH_MIRROR_X         (${touch?.mirrorX ? 1 : 0})`);
  hb.line(`#define NEXORA_TOUCH_MIRROR_Y         (${touch?.mirrorY ? 1 : 0})`);
  hb.line(`#define NEXORA_TOUCH_MAX_POINTS       (${touch?.maxTouchPoints ?? 1})`);
  hb.line("");

  for (const periph of peripherals) {
    const baseMacro = `NEXORA_PERIPH_${sanitizeCIdentifier(periph.id).toUpperCase()}`;
    const primaryPin = findPin(project, periph.pinIds[0]);
    hb.block(
      {
        peripheralId: periph.id,
        pinId: primaryPin?.id,
        gpio: primaryPin?.gpio,
        symbol: `${baseMacro}_GPIO`,
      },
      () => {
        hb.line(`#define ${baseMacro}_GPIO (${primaryPin ? primaryPin.gpio : -1})`);
        if (typeof periph.config.activeHigh === "boolean") {
          hb.line(`#define ${baseMacro}_ACTIVE_HIGH (${periph.config.activeHigh ? 1 : 0})`);
        }
      }
    );
  }

  hb.line("");
  hb.line("esp_err_t nexora_bsp_init(void);");
  hb.line("lv_display_t *nexora_bsp_get_display(void);");
  hb.line("void nexora_bsp_set_backlight(bool on);");
  hb.line("esp_err_t nexora_bsp_gpio_write(int gpio_num, bool level);");
  hb.line("bool nexora_bsp_gpio_read(int gpio_num);");
  hb.line("esp_err_t nexora_bsp_pwm_set_duty(int gpio_num, uint32_t duty_percent);");
  hb.line("esp_err_t nexora_bsp_pwm_set(int gpio_num, uint32_t freq_hz, uint32_t duty_permille);");
  hb.line("esp_err_t nexora_bsp_pwm_set_ex(int gpio_num, uint32_t freq_hz, uint8_t bits, uint32_t duty_permille);");
  hb.line("int32_t nexora_bsp_adc_read(int gpio_num);");
  hb.line("int32_t nexora_bsp_adc_read_mv(int gpio_num);");
  hb.line("");
  hb.line("#ifdef __cplusplus");
  hb.line("}");
  hb.line("#endif");

  const builtHeader = hb.build();

  const srcPath = "firmware/components/nexora_bsp/nexora_bsp.c";
  const sb = new MappedCodeBuilder(srcPath);
  sb.line('#include "nexora_bsp.h"');
  sb.line('#include "driver/gpio.h"');
  if (isSsd1306) {
    sb.line('#include "driver/i2c_master.h"');
    sb.line('#include "esp_lcd_panel_io.h"');
    sb.line('#include "esp_lcd_panel_ops.h"');
    sb.line('#include "esp_lcd_panel_ssd1306.h"');
  } else {
    sb.line('#include "driver/spi_master.h"');
    sb.line('#include "esp_lcd_panel_io.h"');
    sb.line('#include "esp_lcd_panel_ops.h"');
    if (isIli9341) {
      sb.line('#include "esp_lcd_ili9341.h"');
    } else if (isSt7796) {
      sb.line('#include "esp_lcd_st7796.h"');
    } else {
      sb.line('#include "esp_lcd_panel_vendor.h"');
    }
  }
  sb.line('#include "driver/ledc.h"');
  sb.line('#include "esp_adc/adc_oneshot.h"');
  sb.line('#include "esp_adc/adc_cali.h"');
  sb.line('#include "esp_adc/adc_cali_scheme.h"');
  sb.line('#include "esp_heap_caps.h"');
  sb.line('#include "esp_timer.h"');
  sb.line('#include "esp_log.h"');
  sb.line("#include <stdlib.h>");
  sb.line("#include <string.h>");
  sb.line("");
  sb.line('static const char *TAG = "nexora_bsp";');
  sb.line("static esp_lcd_panel_handle_t s_panel_handle = NULL;");
  sb.line("static lv_display_t *s_lvgl_disp = NULL;");
  sb.line("");
  sb.line("static uint32_t nexora_lvgl_tick_ms(void) {");
  sb.line("    return (uint32_t)(esp_timer_get_time() / 1000);");
  sb.line("}");
  sb.line("");
  sb.raw(isSsd1306 ? `
#define NEXORA_I1_PALETTE_BYTES 8
static uint8_t s_oled_buf[NEXORA_DISP_HOR_RES * NEXORA_DISP_VER_RES / 8];

/* LVGL I1 为行优先、MSB 在前；SSD1306 为 8 行一页的列优先格式。 */
static void nexora_lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map) {
    (void)area;
    px_map += NEXORA_I1_PALETTE_BYTES;
    memset(s_oled_buf, 0, sizeof(s_oled_buf));
    for (int y = 0; y < NEXORA_DISP_VER_RES; y++) {
        for (int x = 0; x < NEXORA_DISP_HOR_RES; x++) {
            if (px_map[(NEXORA_DISP_HOR_RES / 8) * y + (x / 8)] & (0x80 >> (x % 8))) {
                s_oled_buf[NEXORA_DISP_HOR_RES * (y / 8) + x] |= (uint8_t)(1 << (y % 8));
            }
        }
    }
    esp_lcd_panel_draw_bitmap(s_panel_handle, 0, 0, NEXORA_DISP_HOR_RES, NEXORA_DISP_VER_RES, s_oled_buf);
    lv_display_flush_ready(disp);
}
` : `
static bool nexora_lvgl_flush_done(esp_lcd_panel_io_handle_t io, esp_lcd_panel_io_event_data_t *edata, void *ctx) {
    (void)io;
    (void)edata;
    lv_display_flush_ready((lv_display_t *)ctx);
    return false;
}

static void nexora_lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map) {
    uint32_t pixels = (uint32_t)(area->x2 - area->x1 + 1) * (uint32_t)(area->y2 - area->y1 + 1);
#if NEXORA_DISP_COLOR_DEPTH == 16
#if NEXORA_DISP_SWAP_BYTES
    lv_draw_rgb565_swap(px_map, pixels);
#else
    (void)pixels;
#endif
#else
    /* LVGL RGB888 内存序为 B,G,R，面板要求 R,G,B */
    for (uint32_t i = 0; i < pixels; i++) {
        uint8_t b = px_map[i * 3];
        px_map[i * 3] = px_map[i * 3 + 2];
        px_map[i * 3 + 2] = b;
    }
#endif
    if (esp_lcd_panel_draw_bitmap(s_panel_handle, area->x1, area->y1, area->x2 + 1, area->y2 + 1, px_map) != ESP_OK) {
        lv_display_flush_ready(disp);
    }
}
`);
  sb.line("");

  if (isSsd1306) {
    sb.line("static esp_err_t nexora_bsp_init_display_i2c_ssd1306(void) {");
    sb.line("    i2c_master_bus_handle_t i2c_bus = NULL;");
    sb.line("    i2c_master_bus_config_t bus_config = {");
    sb.line("        .clk_source = I2C_CLK_SRC_DEFAULT,");
    sb.line("        .i2c_port = NEXORA_DISP_I2C_HOST,");
    sb.line("        .sda_io_num = NEXORA_DISP_PIN_SDA,");
    sb.line("        .scl_io_num = NEXORA_DISP_PIN_SCL,");
    sb.line("        .glitch_ignore_cnt = 7,");
    sb.line("        .flags.enable_internal_pullup = true,");
    sb.line("    };");
    sb.line("    ESP_ERROR_CHECK(i2c_new_master_bus(&bus_config, &i2c_bus));");
    sb.line("");
    sb.line("    esp_lcd_panel_io_handle_t io_handle = NULL;");
    sb.line("    esp_lcd_panel_io_i2c_config_t io_config = {");
    sb.line("        .dev_addr = NEXORA_DISP_I2C_ADDR,");
    sb.line("        .scl_speed_hz = NEXORA_DISP_I2C_FREQ_HZ,");
    sb.line("        .control_phase_bytes = 1,");
    sb.line("        .lcd_cmd_bits = 8,");
    sb.line("        .lcd_param_bits = 8,");
    sb.line("        .dc_bit_offset = 6,");
    sb.line("    };");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_new_panel_io_i2c(i2c_bus, &io_config, &io_handle));");
    sb.line("");
    sb.line("    esp_lcd_panel_ssd1306_config_t ssd1306_config = { .height = NEXORA_DISP_VER_RES };");
    sb.line("    esp_lcd_panel_dev_config_t panel_config = {");
    sb.line("        .reset_gpio_num = NEXORA_DISP_PIN_RST,");
    sb.line("        .bits_per_pixel = 1,");
    sb.line("        .vendor_config = &ssd1306_config,");
    sb.line("    };");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_new_panel_ssd1306(io_handle, &panel_config, &s_panel_handle));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_reset(s_panel_handle));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_init(s_panel_handle));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_invert_color(s_panel_handle, NEXORA_DISP_INVERT_COLORS != 0));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_disp_on_off(s_panel_handle, true));");
    sb.line("");
    sb.line("    s_lvgl_disp = lv_display_create(NEXORA_DISP_HOR_RES, NEXORA_DISP_VER_RES);");
    sb.line("    lv_display_set_color_format(s_lvgl_disp, LV_COLOR_FORMAT_I1);");
    sb.line("    size_t buf_bytes = (NEXORA_DISP_HOR_RES * NEXORA_DISP_VER_RES) / 8 + 8;");
    sb.line("    void *buf1 = heap_caps_calloc(1, buf_bytes, MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);");
    sb.line("    if (buf1 == NULL) return ESP_ERR_NO_MEM;");
    sb.line("    lv_display_set_buffers(s_lvgl_disp, buf1, NULL, buf_bytes, LV_DISPLAY_RENDER_MODE_FULL);");
    sb.line("    lv_display_set_flush_cb(s_lvgl_disp, nexora_lvgl_flush_cb);");
    sb.line('    ESP_LOGI(TAG, "SSD1306 I2C OLED ready: %dx%d @ 0x%02X (%d Hz)", NEXORA_DISP_HOR_RES, NEXORA_DISP_VER_RES, NEXORA_DISP_I2C_ADDR, NEXORA_DISP_I2C_FREQ_HZ);');
    sb.line("    return ESP_OK;");
    sb.line("}");
  } else {
    const panelCreateFn = isIli9341
      ? "esp_lcd_new_panel_ili9341"
      : isSt7796
        ? "esp_lcd_new_panel_st7796"
        : "esp_lcd_new_panel_st7789";

    sb.line("static esp_err_t nexora_bsp_init_display_spi(void) {");
    sb.line("    spi_bus_config_t buscfg = {");
    sb.line("        .sclk_io_num = NEXORA_DISP_PIN_SCLK,");
    sb.line("        .mosi_io_num = NEXORA_DISP_PIN_MOSI,");
    sb.line("        .miso_io_num = -1,");
    sb.line("        .quadwp_io_num = -1,");
    sb.line("        .quadhd_io_num = -1,");
    sb.line("        .max_transfer_sz = NEXORA_DISP_HOR_RES * NEXORA_DISP_BUFFER_LINES * (NEXORA_DISP_COLOR_DEPTH / 8),");
    sb.line("    };");
    sb.line("    ESP_ERROR_CHECK(spi_bus_initialize(NEXORA_DISP_SPI_HOST, &buscfg, SPI_DMA_CH_AUTO));");
    sb.line("");
    sb.line("    esp_lcd_panel_io_handle_t io_handle = NULL;");
    sb.line("    esp_lcd_panel_io_spi_config_t io_config = {");
    sb.line("        .dc_gpio_num = NEXORA_DISP_PIN_DC,");
    sb.line("        .cs_gpio_num = NEXORA_DISP_PIN_CS,");
    sb.line("        .pclk_hz = NEXORA_DISP_SPI_FREQ_HZ,");
    sb.line("        .lcd_cmd_bits = 8,");
    sb.line("        .lcd_param_bits = 8,");
    sb.line("        .spi_mode = 0,");
    sb.line("        .trans_queue_depth = 10,");
    sb.line("    };");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_new_panel_io_spi((esp_lcd_spi_bus_handle_t)NEXORA_DISP_SPI_HOST, &io_config, &io_handle));");
    sb.line("");
    sb.line("    esp_lcd_panel_dev_config_t panel_config = {");
    sb.line("        .reset_gpio_num = NEXORA_DISP_PIN_RST,");
    sb.line("        .rgb_ele_order = NEXORA_DISP_COLOR_ORDER_BGR ? LCD_RGB_ELEMENT_ORDER_BGR : LCD_RGB_ELEMENT_ORDER_RGB,");
    sb.line("        .bits_per_pixel = NEXORA_DISP_COLOR_DEPTH == 24 ? 18 : 16,");
    sb.line("    };");
    sb.line(`    ESP_ERROR_CHECK(${panelCreateFn}(io_handle, &panel_config, &s_panel_handle));`);
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_reset(s_panel_handle));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_init(s_panel_handle));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_invert_color(s_panel_handle, NEXORA_DISP_INVERT_COLORS != 0));");
    sb.line("#if NEXORA_DISP_ROTATION == 90");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_swap_xy(s_panel_handle, true));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_mirror(s_panel_handle, true, false));");
    sb.line("#elif NEXORA_DISP_ROTATION == 180");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_mirror(s_panel_handle, true, true));");
    sb.line("#elif NEXORA_DISP_ROTATION == 270");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_swap_xy(s_panel_handle, true));");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_mirror(s_panel_handle, false, true));");
    sb.line("#endif");
    sb.line("    ESP_ERROR_CHECK(esp_lcd_panel_disp_on_off(s_panel_handle, true));");
    sb.line("");
  sb.raw(`#if NEXORA_DISP_PIN_BL >= 0
    gpio_config_t bl_cfg = {
        .pin_bit_mask = (1ULL << NEXORA_DISP_PIN_BL),
        .mode = GPIO_MODE_OUTPUT,
    };
    ESP_ERROR_CHECK(gpio_config(&bl_cfg));
    gpio_set_level(NEXORA_DISP_PIN_BL, 1);
#endif

    s_lvgl_disp = lv_display_create(NEXORA_DISP_HOR_RES, NEXORA_DISP_VER_RES);
    if (s_lvgl_disp == NULL) return ESP_ERR_NO_MEM;
    lv_display_set_color_format(s_lvgl_disp, NEXORA_DISP_COLOR_DEPTH == 24 ? LV_COLOR_FORMAT_RGB888 : LV_COLOR_FORMAT_RGB565);
    size_t buf_bytes = NEXORA_DISP_HOR_RES * NEXORA_DISP_BUFFER_LINES * (NEXORA_DISP_COLOR_DEPTH / 8);
    void *buf1 = spi_bus_dma_memory_alloc(NEXORA_DISP_SPI_HOST, buf_bytes, 0);
    void *buf2 = NEXORA_DISP_DOUBLE_BUFFER ? spi_bus_dma_memory_alloc(NEXORA_DISP_SPI_HOST, buf_bytes, 0) : NULL;
    if (buf1 == NULL || (NEXORA_DISP_DOUBLE_BUFFER && buf2 == NULL)) return ESP_ERR_NO_MEM;
    lv_display_set_buffers(s_lvgl_disp, buf1, buf2, buf_bytes, LV_DISPLAY_RENDER_MODE_PARTIAL);
    lv_display_set_flush_cb(s_lvgl_disp, nexora_lvgl_flush_cb);
    const esp_lcd_panel_io_callbacks_t cbs = { .on_color_trans_done = nexora_lvgl_flush_done };
    ESP_ERROR_CHECK(esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, s_lvgl_disp));
`);
    sb.line('    ESP_LOGI(TAG, "%s SPI display ready: %dx%d @ %d Hz", NEXORA_DISP_DRIVER_IC, NEXORA_DISP_HOR_RES, NEXORA_DISP_VER_RES, NEXORA_DISP_SPI_FREQ_HZ);');
    sb.line("    return ESP_OK;");
    sb.line("}");
  }
  sb.line("");

  sb.line("static esp_err_t nexora_bsp_init_peripherals(void) {");
  for (const periph of peripherals) {
    const baseMacro = `NEXORA_PERIPH_${sanitizeCIdentifier(periph.id).toUpperCase()}`;
    const primaryPin = findPin(project, periph.pinIds[0]);
    // 无引脚或挂在总线/ADC 上的外设不按 GPIO 初始化
    if (!primaryPin || ["i2c", "spi", "uart", "adc", "special"].includes(primaryPin.mode)) continue;
    const activeHigh = periph.config.activeHigh !== false;
    const initialLevel = (periph.config.defaultState === true) === activeHigh ? 1 : 0;
    sb.block(
      {
        peripheralId: periph.id,
        pinId: primaryPin?.id,
        gpio: primaryPin?.gpio,
      },
      () => {
        sb.line("    {");
        sb.line("        gpio_config_t io_cfg = {");
        sb.line(`            .pin_bit_mask = (1ULL << ${baseMacro}_GPIO),`);
        const isInput = periph.kind === "gpio_input" || primaryPin?.mode === "input";
        sb.line(`            .mode = ${isInput ? "GPIO_MODE_INPUT" : "GPIO_MODE_INPUT_OUTPUT"},`);
        sb.line(`            .pull_up_en = ${primaryPin?.pull === "up" ? "GPIO_PULLUP_ENABLE" : "GPIO_PULLUP_DISABLE"},`);
        sb.line(`            .pull_down_en = ${primaryPin?.pull === "down" ? "GPIO_PULLDOWN_ENABLE" : "GPIO_PULLDOWN_DISABLE"},`);
        sb.line("        };");
        if (!isInput) {
          sb.line(`        gpio_set_level(${baseMacro}_GPIO, ${initialLevel});`);
        }
        sb.line("        ESP_ERROR_CHECK(gpio_config(&io_cfg));");
        sb.line("    }");
      }
    );
  }
  const owned = new Set(peripherals.map((p) => p.pinIds[0]));
  for (const pin of project.hardware.pins) {
    if (owned.has(pin.id) || pin.ownerKind === "display" || pin.ownerKind === "bus") continue;
    if (!["input", "output", "input_output"].includes(pin.mode)) continue;
    sb.block({ pinId: pin.id, gpio: pin.gpio }, () => {
      sb.line(`    {`);
      sb.line(`        gpio_config_t io_cfg = { .pin_bit_mask = (1ULL << ${pin.gpio}), .mode = ${pin.mode === "input" ? "GPIO_MODE_INPUT" : "GPIO_MODE_INPUT_OUTPUT"}, .pull_up_en = ${pin.pull === "up" ? "GPIO_PULLUP_ENABLE" : "GPIO_PULLUP_DISABLE"}, .pull_down_en = ${pin.pull === "down" ? "GPIO_PULLDOWN_ENABLE" : "GPIO_PULLDOWN_DISABLE"} };`);
      sb.line("        ESP_ERROR_CHECK(gpio_config(&io_cfg));");
      sb.line("    }");
    });
  }
  sb.line("    return ESP_OK;");
  sb.line("}");
  sb.line("");
  sb.line("esp_err_t nexora_bsp_init(void) {");
  sb.line("    lv_init();");
  sb.line("    lv_tick_set_cb(nexora_lvgl_tick_ms);");
  if (isSsd1306) {
    sb.line("    ESP_ERROR_CHECK(nexora_bsp_init_display_i2c_ssd1306());");
  } else {
    sb.line("    ESP_ERROR_CHECK(nexora_bsp_init_display_spi());");
  }
  sb.line("#if NEXORA_TOUCH_ENABLED");
  sb.line('    ESP_LOGI(TAG, "Touch controller configured: %s on %s", NEXORA_TOUCH_CONTROLLER, NEXORA_TOUCH_BUS_HOST);');
  sb.line("#endif");
  sb.line("    ESP_ERROR_CHECK(nexora_bsp_init_peripherals());");
  sb.line("    return ESP_OK;");
  sb.line("}");
  sb.line("");
  sb.line("lv_display_t *nexora_bsp_get_display(void) {");
  sb.line("    return s_lvgl_disp;");
  sb.line("}");
  sb.line("");
  sb.raw(`void nexora_bsp_set_backlight(bool on) {
#if NEXORA_DISP_PIN_BL >= 0
    gpio_set_level(NEXORA_DISP_PIN_BL, on ? 1 : 0);
#else
    (void)on;
#endif
}

esp_err_t nexora_bsp_gpio_write(int gpio_num, bool level) {
    if (gpio_num < 0) return ESP_ERR_INVALID_ARG;
    return gpio_set_level((gpio_num_t)gpio_num, level ? 1 : 0);
}

bool nexora_bsp_gpio_read(int gpio_num) {
    if (gpio_num < 0) return false;
    return gpio_get_level((gpio_num_t)gpio_num) != 0;
}

/* LEDC：首次使用时分配通道；相同频率共用定时器。 */
#define NEXORA_PWM_MAX 6
static struct { int gpio; uint32_t freq; uint8_t bits; int timer; } s_pwm[NEXORA_PWM_MAX];
static uint8_t s_pwm_timer_bits[LEDC_TIMER_MAX];
static int s_pwm_count;
static uint32_t s_pwm_timer_freq[LEDC_TIMER_MAX];
static int s_pwm_timer_count;

esp_err_t nexora_bsp_pwm_set_ex(int gpio_num, uint32_t freq_hz, uint8_t bits, uint32_t duty_permille) {
    if (gpio_num < 0 || freq_hz == 0 || bits == 0 || bits > 14 || duty_permille > 1000) return ESP_ERR_INVALID_ARG;
    int ch = -1;
    for (int i = 0; i < s_pwm_count; i++) {
        if (s_pwm[i].gpio == gpio_num) { ch = i; break; }
    }
    uint32_t duty = duty_permille * (1u << bits) / 1000;
    if (ch < 0 || s_pwm[ch].freq != freq_hz || s_pwm[ch].bits != bits) {
        if (ch < 0 && s_pwm_count >= NEXORA_PWM_MAX) return ESP_ERR_NO_MEM;
        int t = -1;
        for (int i = 0; i < s_pwm_timer_count; i++) {
            if (s_pwm_timer_freq[i] == freq_hz && s_pwm_timer_bits[i] == bits) { t = i; break; }
        }
        if (t < 0) {
            if (s_pwm_timer_count >= LEDC_TIMER_MAX) return ESP_ERR_NO_MEM;
            t = s_pwm_timer_count;
            ledc_timer_config_t tcfg = {
                .speed_mode = LEDC_LOW_SPEED_MODE,
                .duty_resolution = (ledc_timer_bit_t)bits,
                .timer_num = (ledc_timer_t)t,
                .freq_hz = freq_hz,
                .clk_cfg = LEDC_AUTO_CLK,
            };
            esp_err_t err = ledc_timer_config(&tcfg);
            if (err != ESP_OK) return err;
            s_pwm_timer_bits[s_pwm_timer_count] = bits;
            s_pwm_timer_freq[s_pwm_timer_count++] = freq_hz;
        }
        int idx = ch < 0 ? s_pwm_count : ch;
        ledc_channel_config_t ccfg = {
            .gpio_num = gpio_num,
            .speed_mode = LEDC_LOW_SPEED_MODE,
            .channel = (ledc_channel_t)idx,
            .timer_sel = (ledc_timer_t)t,
            .duty = duty,
            .hpoint = 0,
        };
        esp_err_t err = ledc_channel_config(&ccfg);
        if (err != ESP_OK) return err;
        s_pwm[idx].gpio = gpio_num;
        s_pwm[idx].freq = freq_hz;
        s_pwm[idx].bits = bits;
        s_pwm[idx].timer = t;
        if (ch < 0) s_pwm_count++;
        return ESP_OK;
    }
    esp_err_t err = ledc_set_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)ch, duty);
    return err == ESP_OK ? ledc_update_duty(LEDC_LOW_SPEED_MODE, (ledc_channel_t)ch) : err;
}

esp_err_t nexora_bsp_pwm_set(int gpio_num, uint32_t freq_hz, uint32_t duty_permille) {
    return nexora_bsp_pwm_set_ex(gpio_num, freq_hz, 10, duty_permille);
}

esp_err_t nexora_bsp_pwm_set_duty(int gpio_num, uint32_t duty_percent) {
    if (duty_percent > 100) return ESP_ERR_INVALID_ARG;
    return nexora_bsp_pwm_set(gpio_num, 5000, duty_percent * 10);
}

static adc_oneshot_unit_handle_t s_adc[2];

/* 返回 ADC 原始值；失败返回 -1。 */
int32_t nexora_bsp_adc_read(int gpio_num) {
    adc_unit_t unit;
    adc_channel_t chan;
    if (gpio_num < 0 || adc_oneshot_io_to_channel(gpio_num, &unit, &chan) != ESP_OK || unit > 1) return -1;
    if (s_adc[unit] == NULL) {
        adc_oneshot_unit_init_cfg_t ucfg = { .unit_id = unit };
        if (adc_oneshot_new_unit(&ucfg, &s_adc[unit]) != ESP_OK) return -1;
    }
    adc_oneshot_chan_cfg_t ccfg = { .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_DEFAULT };
    if (adc_oneshot_config_channel(s_adc[unit], chan, &ccfg) != ESP_OK) return -1;
    int raw = 0;
    return adc_oneshot_read(s_adc[unit], chan, &raw) == ESP_OK ? raw : -1;
}

static adc_cali_handle_t s_adc_cali[2];

/* 返回校准后的毫伏值；失败或芯片无校准数据时返回 -1。 */
int32_t nexora_bsp_adc_read_mv(int gpio_num) {
    int32_t raw = nexora_bsp_adc_read(gpio_num);
    adc_unit_t unit;
    adc_channel_t chan;
    if (raw < 0 || adc_oneshot_io_to_channel(gpio_num, &unit, &chan) != ESP_OK) return -1;
    if (s_adc_cali[unit] == NULL) {
#if ADC_CALI_SCHEME_CURVE_FITTING_SUPPORTED
        adc_cali_curve_fitting_config_t cfg = { .unit_id = unit, .chan = chan, .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_DEFAULT };
        if (adc_cali_create_scheme_curve_fitting(&cfg, &s_adc_cali[unit]) != ESP_OK) return -1;
#elif ADC_CALI_SCHEME_LINE_FITTING_SUPPORTED
        adc_cali_line_fitting_config_t cfg = { .unit_id = unit, .atten = ADC_ATTEN_DB_12, .bitwidth = ADC_BITWIDTH_DEFAULT };
        if (adc_cali_create_scheme_line_fitting(&cfg, &s_adc_cali[unit]) != ESP_OK) return -1;
#else
        return -1;
#endif
    }
    int mv = 0;
    return adc_cali_raw_to_voltage(s_adc_cali[unit], raw, &mv) == ESP_OK ? mv : -1;
}
`);

  const builtSrc = sb.build();

  const extraDeps = isIli9341
    ? [LOCKED_TOOLCHAIN.displayDrivers.ILI9341]
    : isSt7796
      ? [LOCKED_TOOLCHAIN.displayDrivers.ST7796]
      : [];
  return [
    emitComponentManifest("firmware/components/nexora_bsp", { extra: extraDeps }),
    {
      relativePath: "firmware/components/nexora_bsp/CMakeLists.txt",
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
