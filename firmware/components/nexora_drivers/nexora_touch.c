#include "nexora_touch.h"
#include "driver/gpio.h"
#include "driver/i2c_master.h"
#include "driver/spi_master.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <string.h>

static const char *TAG = "nexora_touch";

static nexora_touch_config_t s_cfg;
static bool s_initialized = false;
static spi_device_handle_t s_spi_dev = NULL;
static i2c_master_bus_handle_t s_i2c_bus = NULL;
static i2c_master_dev_handle_t s_i2c_dev = NULL;
static nexora_touch_point_t s_last_pt = { 0, 0, false };

static int16_t clamp_coord(int32_t v, int16_t max_val) {
    if (v < 0) return 0;
    if (v >= max_val) return (int16_t)(max_val - 1);
    return (int16_t)v;
}

static void apply_transform(int32_t raw_x, int32_t raw_y, int16_t *out_x, int16_t *out_y) {
    int32_t x = raw_x;
    int32_t y = raw_y;
    if (s_cfg.swap_xy) {
        int32_t t = x;
        x = y;
        y = t;
    }
    if (s_cfg.mirror_x) {
        x = (s_cfg.hor_res - 1) - x;
    }
    if (s_cfg.mirror_y) {
        y = (s_cfg.ver_res - 1) - y;
    }
    if (s_cfg.rotation == 90) {
        int32_t tx = x;
        x = (s_cfg.hor_res - 1) - y;
        y = tx;
    } else if (s_cfg.rotation == 180) {
        x = (s_cfg.hor_res - 1) - x;
        y = (s_cfg.ver_res - 1) - y;
    } else if (s_cfg.rotation == 270) {
        int32_t tx = x;
        x = y;
        y = (s_cfg.ver_res - 1) - tx;
    }
    *out_x = clamp_coord(x, s_cfg.hor_res);
    *out_y = clamp_coord(y, s_cfg.ver_res);
}

static void touch_hw_reset(int rst_gpio) {
    if (rst_gpio < 0) return;
    gpio_config_t rst_cfg = {
        .pin_bit_mask = (1ULL << rst_gpio),
        .mode = GPIO_MODE_OUTPUT,
    };
    gpio_config(&rst_cfg);
    gpio_set_level((gpio_num_t)rst_gpio, 0);
    vTaskDelay(pdMS_TO_TICKS(10));
    gpio_set_level((gpio_num_t)rst_gpio, 1);
    vTaskDelay(pdMS_TO_TICKS(50));
}

static esp_err_t init_i2c_touch(uint8_t default_addr) {
    if (s_cfg.i2c_sda_gpio < 0 || s_cfg.i2c_scl_gpio < 0) {
        ESP_LOGW(TAG, "I2C touch missing SDA/SCL GPIO; running in stub mode");
        return ESP_OK;
    }
    esp_err_t err = ESP_FAIL;
    if (s_cfg.bus_already_init) {
        err = i2c_master_get_bus_handle((i2c_port_num_t)s_cfg.i2c_host, &s_i2c_bus);
    }
    if (err != ESP_OK || s_i2c_bus == NULL) {
        i2c_master_bus_config_t bus_cfg = {
            .clk_source = I2C_CLK_SRC_DEFAULT,
            .i2c_port = (i2c_port_num_t)s_cfg.i2c_host,
            .sda_io_num = (gpio_num_t)s_cfg.i2c_sda_gpio,
            .scl_io_num = (gpio_num_t)s_cfg.i2c_scl_gpio,
            .glitch_ignore_cnt = 7,
            .flags.enable_internal_pullup = true,
        };
        err = i2c_new_master_bus(&bus_cfg, &s_i2c_bus);
        if (err != ESP_OK) return err;
    }
    i2c_device_config_t dev_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = s_cfg.i2c_addr != 0 ? s_cfg.i2c_addr : default_addr,
        .scl_speed_hz = (uint32_t)(s_cfg.i2c_freq_hz > 0 ? s_cfg.i2c_freq_hz : 400000),
    };
    return i2c_master_bus_add_device(s_i2c_bus, &dev_cfg, &s_i2c_dev);
}

static uint16_t xpt2046_read_cmd(uint8_t cmd) {
    if (s_spi_dev == NULL) return 0;
    uint8_t tx[3] = { cmd, 0x00, 0x00 };
    uint8_t rx[3] = { 0, 0, 0 };
    spi_transaction_t t;
    memset(&t, 0, sizeof(t));
    t.length = 24;
    t.tx_buffer = tx;
    t.rx_buffer = rx;
    if (spi_device_polling_transmit(s_spi_dev, &t) != ESP_OK) return 0;
    return (uint16_t)((((uint16_t)rx[1] << 8) | rx[2]) >> 3) & 0x0FFF;
}

esp_err_t nexora_touch_init(const nexora_touch_config_t *cfg) {
    if (cfg == NULL || cfg->controller == NEXORA_TOUCH_CTRL_NONE) {
        s_initialized = false;
        return ESP_OK;
    }
    s_cfg = *cfg;
    if (s_cfg.hor_res <= 0) s_cfg.hor_res = 240;
    if (s_cfg.ver_res <= 0) s_cfg.ver_res = 320;
    if (s_cfg.cal_x_max <= s_cfg.cal_x_min) {
        s_cfg.cal_x_min = 200;
        s_cfg.cal_x_max = 3900;
    }
    if (s_cfg.cal_y_max <= s_cfg.cal_y_min) {
        s_cfg.cal_y_min = 200;
        s_cfg.cal_y_max = 3900;
    }

    if (s_cfg.int_gpio >= 0) {
        gpio_config_t int_cfg = {
            .pin_bit_mask = (1ULL << s_cfg.int_gpio),
            .mode = GPIO_MODE_INPUT,
            .pull_up_en = GPIO_PULLUP_ENABLE,
        };
        gpio_config(&int_cfg);
    }

    touch_hw_reset(s_cfg.rst_gpio);

    esp_err_t err = ESP_OK;
    switch (s_cfg.controller) {
        case NEXORA_TOUCH_CTRL_XPT2046: {
            if (!s_cfg.bus_already_init && s_cfg.spi_sclk_gpio >= 0 && s_cfg.spi_mosi_gpio >= 0) {
                spi_bus_config_t buscfg = {
                    .mosi_io_num = s_cfg.spi_mosi_gpio,
                    .miso_io_num = s_cfg.spi_miso_gpio,
                    .sclk_io_num = s_cfg.spi_sclk_gpio,
                    .quadwp_io_num = -1,
                    .quadhd_io_num = -1,
                    .max_transfer_sz = 64,
                };
                err = spi_bus_initialize((spi_host_device_t)s_cfg.spi_host, &buscfg, SPI_DMA_CH_AUTO);
                if (err != ESP_OK && err != ESP_ERR_INVALID_STATE) return err;
            }
            if (s_cfg.spi_cs_gpio >= 0) {
                spi_device_interface_config_t devcfg = {
                    .clock_speed_hz = s_cfg.spi_freq_hz > 0 ? s_cfg.spi_freq_hz : 2000000,
                    .mode = 0,
                    .spics_io_num = s_cfg.spi_cs_gpio,
                    .queue_size = 2,
                };
                err = spi_bus_add_device((spi_host_device_t)s_cfg.spi_host, &devcfg, &s_spi_dev);
                if (err != ESP_OK) return err;
            }
            ESP_LOGI(TAG, "XPT2046 touch ready (host=%d cs=%d int=%d)", s_cfg.spi_host, s_cfg.spi_cs_gpio, s_cfg.int_gpio);
            break;
        }
        case NEXORA_TOUCH_CTRL_CST816:
            err = init_i2c_touch(0x15);
            if (err != ESP_OK) return err;
            ESP_LOGI(TAG, "CST816 touch ready (i2c=%d addr=0x%02X)", s_cfg.i2c_host, s_cfg.i2c_addr ? s_cfg.i2c_addr : 0x15);
            break;
        case NEXORA_TOUCH_CTRL_GT911:
            err = init_i2c_touch(0x5D);
            if (err != ESP_OK) return err;
            ESP_LOGI(TAG, "GT911 touch ready (i2c=%d addr=0x%02X)", s_cfg.i2c_host, s_cfg.i2c_addr ? s_cfg.i2c_addr : 0x5D);
            break;
        default:
            return ESP_ERR_NOT_SUPPORTED;
    }
    s_initialized = true;
    return ESP_OK;
}

bool nexora_touch_read(nexora_touch_point_t *out) {
    if (out == NULL) return false;
    out->x = s_last_pt.x;
    out->y = s_last_pt.y;
    out->pressed = false;
    if (!s_initialized) return false;

    switch (s_cfg.controller) {
        case NEXORA_TOUCH_CTRL_XPT2046: {
            if (s_spi_dev == NULL) return false;
            if (s_cfg.int_gpio >= 0 && gpio_get_level((gpio_num_t)s_cfg.int_gpio) != 0) {
                s_last_pt.pressed = false;
                return false;
            }
            uint16_t z1 = xpt2046_read_cmd(0xB0);
            if (z1 < 80) {
                s_last_pt.pressed = false;
                return false;
            }
            int32_t sx = 0, sy = 0;
            for (int i = 0; i < 3; i++) {
                sx += xpt2046_read_cmd(0xD0);
                sy += xpt2046_read_cmd(0x90);
            }
            sx /= 3;
            sy /= 3;
            int32_t x_px = (sx - s_cfg.cal_x_min) * (s_cfg.hor_res - 1) / (s_cfg.cal_x_max - s_cfg.cal_x_min);
            int32_t y_px = (sy - s_cfg.cal_y_min) * (s_cfg.ver_res - 1) / (s_cfg.cal_y_max - s_cfg.cal_y_min);
            apply_transform(x_px, y_px, &out->x, &out->y);
            out->pressed = true;
            s_last_pt = *out;
            return true;
        }
        case NEXORA_TOUCH_CTRL_CST816: {
            if (s_i2c_dev == NULL) return false;
            uint8_t reg = 0x01;
            uint8_t buf[6] = { 0 };
            if (i2c_master_transmit_receive(s_i2c_dev, &reg, 1, buf, sizeof(buf), 20) != ESP_OK) {
                return false;
            }
            if (buf[1] == 0) {
                s_last_pt.pressed = false;
                return false;
            }
            int32_t rx = (int32_t)(((uint16_t)(buf[2] & 0x0F) << 8) | buf[3]);
            int32_t ry = (int32_t)(((uint16_t)(buf[4] & 0x0F) << 8) | buf[5]);
            apply_transform(rx, ry, &out->x, &out->y);
            out->pressed = true;
            s_last_pt = *out;
            return true;
        }
        case NEXORA_TOUCH_CTRL_GT911: {
            if (s_i2c_dev == NULL) return false;
            uint8_t status_reg[2] = { 0x81, 0x4E };
            uint8_t status = 0;
            if (i2c_master_transmit_receive(s_i2c_dev, status_reg, 2, &status, 1, 20) != ESP_OK) {
                return false;
            }
            if ((status & 0x80) == 0) {
                out->pressed = s_last_pt.pressed;
                return out->pressed;
            }
            uint8_t points = status & 0x0F;
            if (points > 0) {
                uint8_t pt_reg[2] = { 0x81, 0x50 };
                uint8_t pt_buf[4] = { 0 };
                if (i2c_master_transmit_receive(s_i2c_dev, pt_reg, 2, pt_buf, sizeof(pt_buf), 20) == ESP_OK) {
                    int32_t rx = (int32_t)((uint16_t)pt_buf[0] | ((uint16_t)pt_buf[1] << 8));
                    int32_t ry = (int32_t)((uint16_t)pt_buf[2] | ((uint16_t)pt_buf[3] << 8));
                    apply_transform(rx, ry, &out->x, &out->y);
                    out->pressed = true;
                    s_last_pt = *out;
                }
            } else {
                s_last_pt.pressed = false;
            }
            uint8_t clear_cmd[3] = { 0x81, 0x4E, 0x00 };
            i2c_master_transmit(s_i2c_dev, clear_cmd, sizeof(clear_cmd), 20);
            return out->pressed;
        }
        default:
            return false;
    }
}
