#include "nexora_button.h"
#include "driver/gpio.h"
#include <string.h>

#define NEXORA_BUTTON_MAX_COUNT 16
#define NEXORA_BUTTON_DEFAULT_DEBOUNCE_MS 30

typedef struct {
    bool used;
    int gpio_num;
    bool active_low;
    uint16_t debounce_ms;
    bool stable_pressed;
    bool last_raw_pressed;
    uint32_t last_change_ms;
    nexora_button_cb_t on_press;
    nexora_button_cb_t on_release;
    void *user_data;
} nexora_button_slot_t;

static nexora_button_slot_t s_buttons[NEXORA_BUTTON_MAX_COUNT];

static bool read_raw_pressed(int gpio_num, bool active_low) {
    int lvl = gpio_get_level((gpio_num_t)gpio_num);
    return active_low ? (lvl == 0) : (lvl != 0);
}

int nexora_button_register(const nexora_button_config_t *cfg) {
    if (cfg == NULL || cfg->gpio_num < 0) return -1;
    int slot = -1;
    for (int i = 0; i < NEXORA_BUTTON_MAX_COUNT; i++) {
        if (!s_buttons[i].used) {
            slot = i;
            break;
        }
    }
    if (slot < 0) return -1;

    gpio_config_t io_cfg = {
        .pin_bit_mask = (1ULL << cfg->gpio_num),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = cfg->pull_up ? GPIO_PULLUP_ENABLE : GPIO_PULLUP_DISABLE,
        .pull_down_en = cfg->pull_down ? GPIO_PULLDOWN_ENABLE : GPIO_PULLDOWN_DISABLE,
    };
    gpio_config(&io_cfg);

    bool initial = read_raw_pressed(cfg->gpio_num, cfg->active_low);
    nexora_button_slot_t *b = &s_buttons[slot];
    memset(b, 0, sizeof(*b));
    b->used = true;
    b->gpio_num = cfg->gpio_num;
    b->active_low = cfg->active_low;
    b->debounce_ms = cfg->debounce_ms > 0 ? cfg->debounce_ms : NEXORA_BUTTON_DEFAULT_DEBOUNCE_MS;
    b->stable_pressed = initial;
    b->last_raw_pressed = initial;
    b->last_change_ms = 0;
    b->on_press = cfg->on_press;
    b->on_release = cfg->on_release;
    b->user_data = cfg->user_data;
    return slot;
}

void nexora_button_poll_all(uint32_t now_ms) {
    for (int i = 0; i < NEXORA_BUTTON_MAX_COUNT; i++) {
        nexora_button_slot_t *b = &s_buttons[i];
        if (!b->used) continue;
        bool raw = read_raw_pressed(b->gpio_num, b->active_low);
        if (raw != b->last_raw_pressed) {
            b->last_raw_pressed = raw;
            b->last_change_ms = now_ms;
        } else if (raw != b->stable_pressed && (now_ms - b->last_change_ms) >= b->debounce_ms) {
            b->stable_pressed = raw;
            if (raw && b->on_press != NULL) {
                b->on_press(b->user_data);
            } else if (!raw && b->on_release != NULL) {
                b->on_release(b->user_data);
            }
        }
    }
}

bool nexora_button_is_pressed(int button_id) {
    if (button_id < 0 || button_id >= NEXORA_BUTTON_MAX_COUNT || !s_buttons[button_id].used) return false;
    return s_buttons[button_id].stable_pressed;
}

void nexora_button_reset_all(void) {
    memset(s_buttons, 0, sizeof(s_buttons));
}
