#include "nexora_widget_registry.h"
#include <string.h>

static void safe_copy_str(char *dst, size_t dst_cap, const char *src) {
    if (dst_cap == 0u) return;
    if (!src) {
        dst[0] = '\0';
        return;
    }
    size_t len = strlen(src);
    if (len >= dst_cap) {
        len = dst_cap - 1u;
    }
    memcpy(dst, src, len);
    dst[len] = '\0';
}

void nexora_widget_registry_init(nexora_widget_registry_t *registry) {
    if (!registry) return;
    memset(registry, 0, sizeof(*registry));
}

bool nexora_widget_registry_register(
    nexora_widget_registry_t *registry,
    const char *widget_id,
    lv_obj_t *obj
) {
    if (!registry || !widget_id || widget_id[0] == '\0' || !obj) {
        return false;
    }

    size_t free_idx = NEXORA_WIDGET_REGISTRY_CAPACITY;
    for (size_t i = 0; i < NEXORA_WIDGET_REGISTRY_CAPACITY; ++i) {
        if (registry->entries[i].in_use) {
            if (strcmp(registry->entries[i].id, widget_id) == 0) {
                registry->entries[i].obj = obj;
                return true;
            }
        } else if (free_idx == NEXORA_WIDGET_REGISTRY_CAPACITY) {
            free_idx = i;
        }
    }

    if (free_idx == NEXORA_WIDGET_REGISTRY_CAPACITY) {
        return false;
    }

    safe_copy_str(registry->entries[free_idx].id, NEXORA_WIDGET_ID_MAX_LEN, widget_id);
    registry->entries[free_idx].obj = obj;
    registry->entries[free_idx].in_use = true;
    registry->count += 1u;
    return true;
}

bool nexora_widget_registry_unregister(
    nexora_widget_registry_t *registry,
    const char *widget_id
) {
    if (!registry || !widget_id) return false;
    for (size_t i = 0; i < NEXORA_WIDGET_REGISTRY_CAPACITY; ++i) {
        if (registry->entries[i].in_use && strcmp(registry->entries[i].id, widget_id) == 0) {
            memset(&registry->entries[i], 0, sizeof(registry->entries[i]));
            if (registry->count > 0u) {
                registry->count -= 1u;
            }
            return true;
        }
    }
    return false;
}

lv_obj_t *nexora_widget_registry_find_by_id(
    const nexora_widget_registry_t *registry,
    const char *widget_id
) {
    if (!registry || !widget_id) return NULL;
    for (size_t i = 0; i < NEXORA_WIDGET_REGISTRY_CAPACITY; ++i) {
        if (registry->entries[i].in_use && strcmp(registry->entries[i].id, widget_id) == 0) {
            return registry->entries[i].obj;
        }
    }
    return NULL;
}

const char *nexora_widget_registry_find_id_by_obj(
    const nexora_widget_registry_t *registry,
    const lv_obj_t *obj
) {
    if (!registry || !obj) return NULL;
    for (size_t i = 0; i < NEXORA_WIDGET_REGISTRY_CAPACITY; ++i) {
        if (registry->entries[i].in_use && registry->entries[i].obj == obj) {
            return registry->entries[i].id;
        }
    }
    return NULL;
}

size_t nexora_widget_registry_count(const nexora_widget_registry_t *registry) {
    return registry ? registry->count : 0u;
}

void nexora_widget_registry_foreach(
    const nexora_widget_registry_t *registry,
    nexora_widget_visit_fn fn,
    void *user_ctx
) {
    if (!registry || !fn) return;
    for (size_t i = 0; i < NEXORA_WIDGET_REGISTRY_CAPACITY; ++i) {
        if (registry->entries[i].in_use) {
            fn(registry->entries[i].id, registry->entries[i].obj, user_ctx);
        }
    }
}
