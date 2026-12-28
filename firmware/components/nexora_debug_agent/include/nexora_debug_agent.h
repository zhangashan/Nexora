#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "nexora_debug_protocol.h"
#include "nexora_widget_registry.h"
#include "nexora_asset_cache.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NEXORA_AGENT_QUEUE_CAPACITY 32u
#define NEXORA_AGENT_MAX_STR_LEN    64u
#define NEXORA_AGENT_MAX_PROP_JSON  256u

typedef int (*nexora_tx_write_fn)(const uint8_t *data, size_t len, void *user_ctx);
typedef void (*nexora_mutex_fn)(void *mutex_ctx);

typedef struct {
    uint16_t msg_type;
    char widget_id[NEXORA_AGENT_MAX_STR_LEN];
    char parent_id[NEXORA_AGENT_MAX_STR_LEN];
    char key_or_type[NEXORA_AGENT_MAX_STR_LEN];
    char json_value[NEXORA_AGENT_MAX_PROP_JSON];
    uint16_t index;
} nexora_lvgl_cmd_t;

typedef struct {
    void (*on_ui_set_prop)(const char *widget_id, const char *prop, const char *value_json, lv_obj_t *obj, void *ctx);
    void (*on_ui_create_widget)(const char *parent_id, const char *widget_id, const char *widget_type, uint16_t index, const char *props_json, void *ctx);
    void (*on_ui_delete_widget)(const char *widget_id, lv_obj_t *obj, void *ctx);
    void (*on_ui_switch_page)(const char *page_id, void *ctx);
    void (*on_sync_mode_changed)(nexora_sync_mode_t mode, bool reset_temp_props, void *ctx);
    void (*on_asset_committed)(const nexora_asset_slot_t *slot, void *ctx);
    void *user_ctx;
} nexora_agent_callbacks_t;

typedef struct {
    const char *firmware_version;
    const char *project_model_hash;
    const char *asset_manifest_hash;
    nexora_tx_write_fn tx_write;
    void *tx_ctx;
    nexora_mutex_fn lock_fn;
    nexora_mutex_fn unlock_fn;
    void *mutex_ctx;
    nexora_agent_callbacks_t callbacks;
} nexora_agent_config_t;

typedef enum {
    NEXORA_PARSE_WAIT_SOF0 = 0,
    NEXORA_PARSE_WAIT_SOF1,
    NEXORA_PARSE_READ_HEADER,
    NEXORA_PARSE_READ_PAYLOAD,
    NEXORA_PARSE_READ_CRC
} nexora_parse_state_t;

typedef struct {
    nexora_parse_state_t state;
    uint8_t header_buf[NEXORA_PROTO_HEADER_SIZE];
    size_t header_pos;
    uint16_t msg_type;
    uint16_t seq;
    uint16_t payload_len;
    uint8_t payload_buf[NEXORA_PROTO_MAX_PAYLOAD_SIZE];
    size_t payload_pos;
    uint8_t crc_buf[NEXORA_PROTO_CRC_SIZE];
    size_t crc_pos;
    uint32_t frames_ok;
    uint32_t crc_errors;
} nexora_frame_parser_t;

typedef struct {
    nexora_lvgl_cmd_t items[NEXORA_AGENT_QUEUE_CAPACITY];
    size_t head;
    size_t tail;
    size_t count;
    uint32_t dropped;
} nexora_lvgl_queue_t;

typedef struct {
    nexora_agent_config_t config;
    nexora_sync_mode_t sync_mode;
    nexora_frame_parser_t parser;
    nexora_widget_registry_t widgets;
    nexora_asset_cache_t assets;
    nexora_lvgl_queue_t lvgl_queue;
    uint16_t next_tx_seq;
} nexora_debug_agent_t;

/* 底层二进制帧编码函数（与 packages/core-model/src/protocol.ts 逐字节一致） */
size_t nexora_frame_encode(
    uint8_t *out_buf,
    size_t out_capacity,
    uint8_t version,
    uint8_t flags,
    uint16_t msg_type,
    uint16_t seq,
    const uint8_t *payload,
    uint16_t payload_len
);

void nexora_debug_agent_init(nexora_debug_agent_t *agent, const nexora_agent_config_t *config);
void nexora_debug_agent_deinit(nexora_debug_agent_t *agent);

/* 串口接收线程调用：逐字节解析并响应/入队 */
size_t nexora_debug_agent_feed_bytes(nexora_debug_agent_t *agent, const uint8_t *data, size_t len);

/* LVGL 主循环线程调用：线程安全消费队列并更新控件 */
size_t nexora_debug_agent_process_lvgl(nexora_debug_agent_t *agent);

/* 主动上报接口 */
bool nexora_debug_agent_report_touch(
    nexora_debug_agent_t *agent,
    const char *widget_id,
    nexora_touch_event_type_t event_type,
    int16_t x,
    int16_t y,
    int32_t value,
    uint32_t timestamp_ms
);

bool nexora_debug_agent_report_memory_stats(
    nexora_debug_agent_t *agent,
    const nexora_memory_stats_t *stats
);

bool nexora_debug_agent_send_heartbeat(nexora_debug_agent_t *agent);

#ifdef __cplusplus
}
#endif
