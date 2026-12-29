#include "nexora_rt.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include <math.h>
#include <stdio.h>
#include <string.h>
#include "esp_random.h"
#include "esp_system.h"
#include "esp_timer.h"

static SemaphoreHandle_t s_lvgl_mutex;
static int s_lock_depth;

void nexora_rt_init(void) {
    if (s_lvgl_mutex == NULL) {
        s_lvgl_mutex = xSemaphoreCreateRecursiveMutex();
        configASSERT(s_lvgl_mutex);
    }
}

bool nexora_rt_lvgl_lock(int timeout_ms) {
    nexora_rt_init();
    TickType_t ticks = timeout_ms < 0 ? portMAX_DELAY : pdMS_TO_TICKS(timeout_ms);
    if (xSemaphoreTakeRecursive(s_lvgl_mutex, ticks) != pdTRUE) return false;
    s_lock_depth++;
    return true;
}

void nexora_rt_lvgl_unlock(void) {
    if (s_lvgl_mutex == NULL) return;
    s_lock_depth--;
    xSemaphoreGiveRecursive(s_lvgl_mutex);
}

void nexora_rt_delay_ms(uint32_t ms) {
    TickType_t ticks = pdMS_TO_TICKS(ms);
    if (ticks == 0) ticks = 1;
    int held = 0;
    if (s_lvgl_mutex != NULL && xSemaphoreGetMutexHolder(s_lvgl_mutex) == xTaskGetCurrentTaskHandle()) {
        held = s_lock_depth;
        for (int i = 0; i < held; i++) nexora_rt_lvgl_unlock();
    }
    vTaskDelay(ticks);
    for (int i = 0; i < held; i++) nexora_rt_lvgl_lock(-1);
}

void nexora_rt_yield(void) {
    nexora_rt_delay_ms(1);
}

uint32_t nexora_rt_millis(void) {
    return (uint32_t)(esp_timer_get_time() / 1000);
}

void nexora_rt_print(const char *text) {
    printf("%s\n", text ? text : "");
}

void nexora_rt_reboot(void) {
    esp_restart();
}

float nexora_rt_safe_div(float a, float b) {
    return b == 0.0f ? 0.0f : a / b;
}

float nexora_rt_mod(float a, float b) {
    if (b == 0.0f) return 0.0f;
    float r = fmodf(a, b);
    if (r != 0.0f && ((r < 0.0f) != (b < 0.0f))) r += b;
    return r;
}

float nexora_rt_random(float a, float b) {
    if (a > b) { float t = a; a = b; b = t; }
    float u = (float)(esp_random() >> 8) / 16777216.0f;
    if (a == floorf(a) && b == floorf(b)) {
        float r = a + floorf(u * (b - a + 1.0f));
        return r > b ? b : r;
    }
    return a + u * (b - a);
}

int32_t nexora_rt_wrap_i32(uint32_t u) {
    return u <= (uint32_t)INT32_MAX ? (int32_t)u : (int32_t)(u - 2147483648u) - INT32_MAX - 1;
}
int32_t nexora_rt_iadd(int32_t a, int32_t b) { return nexora_rt_wrap_i32((uint32_t)a + (uint32_t)b); }
int32_t nexora_rt_isub(int32_t a, int32_t b) { return nexora_rt_wrap_i32((uint32_t)a - (uint32_t)b); }
int32_t nexora_rt_imul(int32_t a, int32_t b) { return nexora_rt_wrap_i32((uint32_t)a * (uint32_t)b); }

int32_t nexora_rt_to_i32(float v) {
    if (!isfinite(v)) return 0;
    if (v >= -2147483648.0f && v < 2147483648.0f) return (int32_t)v;
    double m = fmod(trunc((double)v), 4294967296.0);
    if (m < 0) m += 4294967296.0;
    return nexora_rt_wrap_i32((uint32_t)m);
}

static uint32_t s_timer_base;
int32_t nexora_rt_timer_ms(void) { return nexora_rt_wrap_i32(nexora_rt_millis() - s_timer_base); }
void nexora_rt_timer_reset(void) { s_timer_base = nexora_rt_millis(); }

static char s_str_pool[8][NEXORA_RT_STR_CAP];
static unsigned s_str_idx;
static char *next_buf(void) { return s_str_pool[s_str_idx++ % 8]; }

void nexora_rt_strcpy(char *dst, size_t cap, const char *src) {
    if (cap == 0) return;
    if (src == NULL) src = "";
    size_t n = strlen(src);
    if (n >= cap) {
        n = cap - 1;
        while (n > 0 && ((unsigned char)src[n] & 0xC0) == 0x80) n--;
    }
    memmove(dst, src, n);
    dst[n] = 0;
}

const char *nexora_rt_str_num(float v) {
    char *b = next_buf();
    snprintf(b, NEXORA_RT_STR_CAP, "%.7g", (double)v);
    return b;
}

const char *nexora_rt_str_i32(int32_t v) {
    char *b = next_buf();
    snprintf(b, NEXORA_RT_STR_CAP, "%ld", (long)v);
    return b;
}

const char *nexora_rt_concat(const char *a, const char *b) {
    char tmp[NEXORA_RT_STR_CAP];
    nexora_rt_strcpy(tmp, sizeof(tmp), a);
    size_t n = strlen(tmp);
    nexora_rt_strcpy(tmp + n, sizeof(tmp) - n, b);
    char *out = next_buf();
    memcpy(out, tmp, strlen(tmp) + 1);
    return out;
}

int32_t nexora_rt_strlen(const char *s) {
    int32_t n = 0;
    for (; s && *s; s++) if (((unsigned char)*s & 0xC0) != 0x80) n++;
    return n;
}
