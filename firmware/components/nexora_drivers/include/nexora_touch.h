#pragma once
/* Nexora 触摸屏驱动：支持 XPT2046 (SPI)、CST816 (I2C)、GT911 (I2C)。 */
#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

typedef enum {
    NEXORA_TOUCH_CTRL_NONE = 0,
    NEXORA_TOUCH_CTRL_XPT2046 = 1,
    NEXORA_TOUCH_CTRL_CST816 = 2,
    NEXORA_TOUCH_CTRL_GT911 = 3,
} nexora_touch_controller_t;

typedef struct {
    nexora_touch_controller_t controller;
    /* SPI (XPT2046) */
    int spi_host;
    int spi_mosi_gpio;
    int spi_miso_gpio;
    int spi_sclk_gpio;
    int spi_cs_gpio;
    int spi_freq_hz;
    /* I2C (CST816 / GT911) */
    int i2c_host;
    int i2c_sda_gpio;
    int i2c_scl_gpio;
    uint8_t i2c_addr;
    int i2c_freq_hz;
    bool bus_already_init;
    /* Control pins */
    int int_gpio;
    int rst_gpio;
    /* Screen geometry & calibration */
    int16_t hor_res;
    int16_t ver_res;
    uint16_t rotation;
    bool swap_xy;
    bool mirror_x;
    bool mirror_y;
    int16_t cal_x_min;
    int16_t cal_x_max;
    int16_t cal_y_min;
    int16_t cal_y_max;
} nexora_touch_config_t;

typedef struct {
    int16_t x;
    int16_t y;
    bool pressed;
} nexora_touch_point_t;

esp_err_t nexora_touch_init(const nexora_touch_config_t *cfg);
bool nexora_touch_read(nexora_touch_point_t *out);

#ifdef __cplusplus
}
#endif
