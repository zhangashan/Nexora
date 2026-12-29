#pragma once
/* Nexora 实体 GPIO 按键防抖驱动：支持上拉/下拉、低有效/高有效与按下/释放回调。 */
#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef void (*nexora_button_cb_t)(void *user_data);

typedef struct {
    int gpio_num;
    bool active_low;
    bool pull_up;
    bool pull_down;
    uint16_t debounce_ms;
    nexora_button_cb_t on_press;
    nexora_button_cb_t on_release;
    void *user_data;
} nexora_button_config_t;

int nexora_button_register(const nexora_button_config_t *cfg);
void nexora_button_poll_all(uint32_t now_ms);
bool nexora_button_is_pressed(int button_id);
void nexora_button_reset_all(void);

#ifdef __cplusplus
}
#endif
