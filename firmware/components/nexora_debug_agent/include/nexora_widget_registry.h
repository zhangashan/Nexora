#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#if defined(ESP_PLATFORM) && defined(__has_include)
#if __has_include("lvgl.h")
#include "lvgl.h"
#define NEXORA_HAS_LVGL 1
#endif
#endif

#ifndef NEXORA_HAS_LVGL
typedef struct lv_obj_t lv_obj_t;
#endif

#ifdef __cplusplus
extern "C" {
#endif

#define NEXORA_WIDGET_ID_MAX_LEN 64u
#define NEXORA_WIDGET_REGISTRY_CAPACITY 128u

typedef struct {
    char id[NEXORA_WIDGET_ID_MAX_LEN];
    lv_obj_t *obj;
    bool in_use;
} nexora_widget_entry_t;

typedef struct {
    nexora_widget_entry_t entries[NEXORA_WIDGET_REGISTRY_CAPACITY];
    size_t count;
} nexora_widget_registry_t;

typedef void (*nexora_widget_visit_fn)(const char *widget_id, lv_obj_t *obj, void *user_ctx);

void nexora_widget_registry_init(nexora_widget_registry_t *registry);
bool nexora_widget_registry_register(nexora_widget_registry_t *registry, const char *widget_id, lv_obj_t *obj);
bool nexora_widget_registry_unregister(nexora_widget_registry_t *registry, const char *widget_id);
lv_obj_t *nexora_widget_registry_find_by_id(const nexora_widget_registry_t *registry, const char *widget_id);
const char *nexora_widget_registry_find_id_by_obj(const nexora_widget_registry_t *registry, const lv_obj_t *obj);
size_t nexora_widget_registry_count(const nexora_widget_registry_t *registry);
void nexora_widget_registry_foreach(const nexora_widget_registry_t *registry, nexora_widget_visit_fn fn, void *user_ctx);

#ifdef __cplusplus
}
#endif
