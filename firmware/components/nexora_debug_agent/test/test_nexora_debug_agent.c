#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "nexora_debug_agent.h"

struct lv_obj_t {
    int dummy_id;
};

typedef struct {
    uint8_t buf[2048];
    size_t len;
    int tx_count;
} mock_tx_t;

typedef struct {
    int lock_calls;
    int unlock_calls;
} mock_mutex_t;

typedef struct {
    int set_prop_calls;
    char last_widget_id[64];
    char last_prop[64];
    char last_val[128];
    lv_obj_t *last_obj;
    int mode_changes;
    nexora_sync_mode_t last_mode;
    int assets_committed;
} mock_cb_ctx_t;

static int mock_tx_write(const uint8_t *data, size_t len, void *ctx) {
    mock_tx_t *tx = (mock_tx_t *)ctx;
    assert(tx->len + len <= sizeof(tx->buf));
    memcpy(tx->buf + tx->len, data, len);
    tx->len += len;
    tx->tx_count += 1;
    return (int)len;
}

static void mock_lock(void *ctx) {
    ((mock_mutex_t *)ctx)->lock_calls += 1;
}

static void mock_unlock(void *ctx) {
    ((mock_mutex_t *)ctx)->unlock_calls += 1;
}

static void on_set_prop(const char *wid, const char *prop, const char *val, lv_obj_t *obj, void *ctx) {
    mock_cb_ctx_t *c = (mock_cb_ctx_t *)ctx;
    c->set_prop_calls += 1;
    strncpy(c->last_widget_id, wid, sizeof(c->last_widget_id) - 1u);
    strncpy(c->last_prop, prop, sizeof(c->last_prop) - 1u);
    strncpy(c->last_val, val, sizeof(c->last_val) - 1u);
    c->last_obj = obj;
}

static void on_mode_changed(nexora_sync_mode_t mode, bool reset_temp, void *ctx) {
    (void)reset_temp;
    mock_cb_ctx_t *c = (mock_cb_ctx_t *)ctx;
    c->mode_changes += 1;
    c->last_mode = mode;
}

static void on_asset_committed(const nexora_asset_slot_t *slot, void *ctx) {
    (void)slot;
    ((mock_cb_ctx_t *)ctx)->assets_committed += 1;
}

static size_t append_lp_str(uint8_t *dst, size_t off, const char *s) {
    uint16_t n = (uint16_t)strlen(s);
    dst[off] = (uint8_t)(n & 0xFFu);
    dst[off + 1u] = (uint8_t)((n >> 8) & 0xFFu);
    memcpy(dst + off + 2u, s, n);
    return off + 2u + n;
}

static void test_golden_frame_and_crc(void) {
    uint8_t payload[2] = { 0x4Fu, 0x4Bu }; /* "OK" */
    uint8_t frame[64];
    size_t n = nexora_frame_encode(
        frame, sizeof(frame),
        NEXORA_PROTO_VERSION,
        NEXORA_FLAG_ACK_REQ,
        NEXORA_MSG_HEARTBEAT,
        1u,
        payload,
        2u
    );
    assert(n == 14u);
    assert(frame[0] == 0xAAu && frame[1] == 0x55u);
    assert(frame[2] == 0x01u && frame[3] == 0x01u);
    assert(frame[4] == 0x01u && frame[5] == 0x00u);
    assert(frame[6] == 0x01u && frame[7] == 0x00u);
    assert(frame[8] == 0x02u && frame[9] == 0x00u);
    assert(frame[10] == 0x4Fu && frame[11] == 0x4Bu);

    uint16_t expected_crc = nexora_crc16_ccitt(frame + 2, 10u);
    assert(frame[12] == (uint8_t)(expected_crc & 0xFFu));
    assert(frame[13] == (uint8_t)((expected_crc >> 8) & 0xFFu));
    printf("  [PASS] test_golden_frame_and_crc\n");
}

static void test_widget_registry(void) {
    nexora_widget_registry_t reg;
    nexora_widget_registry_init(&reg);

    struct lv_obj_t btn = { .dummy_id = 101 };
    struct lv_obj_t lbl = { .dummy_id = 102 };

    assert(nexora_widget_registry_register(&reg, "widget_btn_start", &btn));
    assert(nexora_widget_registry_register(&reg, "widget_lbl_status", &lbl));
    assert(nexora_widget_registry_count(&reg) == 2u);
    assert(nexora_widget_registry_find_by_id(&reg, "widget_btn_start") == &btn);
    assert(strcmp(nexora_widget_registry_find_id_by_obj(&reg, &lbl), "widget_lbl_status") == 0);
    assert(nexora_widget_registry_unregister(&reg, "widget_btn_start"));
    assert(nexora_widget_registry_find_by_id(&reg, "widget_btn_start") == NULL);
    assert(nexora_widget_registry_count(&reg) == 1u);
    printf("  [PASS] test_widget_registry\n");
}

static void test_streaming_parser_lvgl_queue_and_handshake(void) {
    mock_tx_t tx = {0};
    mock_mutex_t mtx = {0};
    mock_cb_ctx_t cb = {0};
    struct lv_obj_t btn = { .dummy_id = 7 };

    nexora_agent_config_t cfg = {
        .firmware_version = "1.0.0",
        .project_model_hash = "abcd1234",
        .asset_manifest_hash = "5678ef90",
        .tx_write = mock_tx_write,
        .tx_ctx = &tx,
        .lock_fn = mock_lock,
        .unlock_fn = mock_unlock,
        .mutex_ctx = &mtx,
        .callbacks = {
            .on_ui_set_prop = on_set_prop,
            .on_sync_mode_changed = on_mode_changed,
            .on_asset_committed = on_asset_committed,
            .user_ctx = &cb,
        },
    };

    nexora_debug_agent_t agent;
    nexora_debug_agent_init(&agent, &cfg);
    assert(nexora_widget_registry_register(&agent.widgets, "widget_btn_start", &btn));

    /* 1. 脏字节 + 损坏 CRC 帧 + 握手帧 + 模式切换帧 + UI_SET_PROP 帧（粘包 + 逐字节半包） */
    uint8_t stream[512];
    size_t slen = 0u;
    stream[slen++] = 0x00u;
    stream[slen++] = 0xFFu;
    stream[slen++] = 0xAAu; /* 假 SOF0 */
    stream[slen++] = 0x12u;

    /* 损坏帧 */
    uint8_t bad_frame[32];
    size_t bad_n = nexora_frame_encode(bad_frame, sizeof(bad_frame), 1u, NEXORA_FLAG_ACK_REQ, NEXORA_MSG_HEARTBEAT, 9u, NULL, 0u);
    bad_frame[bad_n - 1u] ^= 0xFFu;
    memcpy(stream + slen, bad_frame, bad_n);
    slen += bad_n;

    /* HANDSHAKE_REQ */
    uint8_t hs_frame[32];
    size_t hs_n = nexora_frame_encode(hs_frame, sizeof(hs_frame), 1u, NEXORA_FLAG_ACK_REQ, NEXORA_MSG_HANDSHAKE_REQ, 10u, NULL, 0u);
    memcpy(stream + slen, hs_frame, hs_n);
    slen += hs_n;

    /* SET_SYNC_MODE -> design_sync */
    uint8_t mode_p[2] = { 1u, 0u };
    uint8_t mode_frame[32];
    size_t mode_n = nexora_frame_encode(mode_frame, sizeof(mode_frame), 1u, NEXORA_FLAG_ACK_REQ, NEXORA_MSG_SET_SYNC_MODE, 11u, mode_p, 2u);
    memcpy(stream + slen, mode_frame, mode_n);
    slen += mode_n;

    /* UI_SET_PROP */
    uint8_t prop_p[128];
    size_t po = 0u;
    po = append_lp_str(prop_p, po, "widget_btn_start");
    po = append_lp_str(prop_p, po, "text");
    po = append_lp_str(prop_p, po, "\"RUN\"");
    uint8_t prop_frame[160];
    size_t prop_n = nexora_frame_encode(prop_frame, sizeof(prop_frame), 1u, NEXORA_FLAG_ACK_REQ, NEXORA_MSG_UI_SET_PROP, 12u, prop_p, (uint16_t)po);
    memcpy(stream + slen, prop_frame, prop_n);
    slen += prop_n;

    /* 逐字节喂入 */
    size_t dispatched = 0u;
    for (size_t i = 0; i < slen; ++i) {
        dispatched += nexora_debug_agent_feed_bytes(&agent, &stream[i], 1u);
    }

    assert(dispatched == 3u);
    assert(agent.parser.crc_errors == 1u);
    assert(agent.parser.frames_ok == 3u);
    assert(cb.mode_changes == 1 && cb.last_mode == NEXORA_SYNC_MODE_DESIGN_SYNC);
    assert(cb.set_prop_calls == 0); /* 尚未在 LVGL 线程消费 */

    /* LVGL 线程消费队列 */
    size_t consumed = nexora_debug_agent_process_lvgl(&agent);
    assert(consumed == 1u);
    assert(cb.set_prop_calls == 1);
    assert(cb.last_obj == &btn);
    assert(strcmp(cb.last_prop, "text") == 0);
    assert(mtx.lock_calls > 0 && mtx.lock_calls == mtx.unlock_calls);

    /* 触摸上报与内存遥测上报 */
    int tx_before = tx.tx_count;
    assert(nexora_debug_agent_report_touch(&agent, "widget_btn_start", NEXORA_TOUCH_PRESSED, 120, 160, 1, 9999u));
    nexora_memory_stats_t mem = {
        .heap_free_bytes = 200000u,
        .heap_total_bytes = 320000u,
        .heap_min_free_bytes = 180000u,
        .psram_free_bytes = 8000000u,
        .psram_total_bytes = 8388608u,
        .flash_used_bytes = 1000000u,
        .flash_total_bytes = 16777216u,
        .task_count = 6u,
        .timer_count = 2u,
        .uptime_ms = 12345u,
        .reset_reason = 1u,
    };
    assert(nexora_debug_agent_report_memory_stats(&agent, &mem));
    assert(nexora_debug_agent_send_heartbeat(&agent));
    assert(tx.tx_count == tx_before + 3);

    nexora_debug_agent_deinit(&agent);
    printf("  [PASS] test_streaming_parser_lvgl_queue_and_handshake\n");
}

static void test_asset_cache_chunking_and_rollback(void) {
    nexora_asset_cache_t cache;
    nexora_asset_cache_init(&cache);

    uint8_t img_v1[100];
    for (size_t i = 0; i < sizeof(img_v1); ++i) img_v1[i] = (uint8_t)(i + 1u);
    uint32_t crc_v1 = nexora_crc32(img_v1, sizeof(img_v1));

    assert(nexora_asset_cache_begin(&cache, "asset_logo", NEXORA_ASSET_IMAGE, 100u, 2u, 50u, crc_v1) == NEXORA_ERR_OK);
    /* 故意传错单块 CRC16，应拒绝 */
    assert(nexora_asset_cache_write_chunk(&cache, "asset_logo", 0u, 0x0000u, img_v1, 50u) == NEXORA_ERR_ASSET_CRC_MISMATCH);
    /* 正确重传 2 块并提交 */
    assert(nexora_asset_cache_write_chunk(&cache, "asset_logo", 0u, nexora_crc16_ccitt(img_v1, 50u), img_v1, 50u) == NEXORA_ERR_OK);
    assert(nexora_asset_cache_write_chunk(&cache, "asset_logo", 1u, nexora_crc16_ccitt(img_v1 + 50, 50u), img_v1 + 50, 50u) == NEXORA_ERR_OK);
    assert(nexora_asset_cache_commit(&cache, "asset_logo", crc_v1) == NEXORA_ERR_OK);

    const nexora_asset_slot_t *active = nexora_asset_cache_get_active(&cache, "asset_logo");
    assert(active != NULL && active->size_bytes == 100u && active->crc32 == crc_v1);
    assert(memcmp(active->data, img_v1, 100u) == 0);

    /* 更新 v2 时整包 CRC 校验失败，必须回滚且保留 v1 不受破坏 */
    uint8_t img_v2[60];
    memset(img_v2, 0xCC, sizeof(img_v2));
    assert(nexora_asset_cache_begin(&cache, "asset_logo", NEXORA_ASSET_IMAGE, 60u, 1u, 60u, 0x12345678u) == NEXORA_ERR_OK);
    assert(nexora_asset_cache_write_chunk(&cache, "asset_logo", 0u, nexora_crc16_ccitt(img_v2, 60u), img_v2, 60u) == NEXORA_ERR_OK);
    assert(nexora_asset_cache_commit(&cache, "asset_logo", 0x12345678u) == NEXORA_ERR_ASSET_CRC_MISMATCH);

    active = nexora_asset_cache_get_active(&cache, "asset_logo");
    assert(active != NULL && active->size_bytes == 100u && active->crc32 == crc_v1);
    assert(memcmp(active->data, img_v1, 100u) == 0);

    nexora_asset_cache_deinit(&cache);
    printf("  [PASS] test_asset_cache_chunking_and_rollback\n");
}

static void test_asset_cache_rejects_unsafe_input(void) {
    nexora_asset_cache_t cache;
    nexora_asset_cache_init(&cache);

    uint8_t data[4] = { 1u, 2u, 3u, 4u };
    uint32_t full_crc = nexora_crc32(data, sizeof(data));

    /* SEC-05: 零长度与超限资源必须拒绝，且不得分配暂存区。 */
    assert(nexora_asset_cache_begin(&cache, "asset_zero", NEXORA_ASSET_IMAGE, 0u, 1u, 1u, 0u) == NEXORA_ERR_BAD_PAYLOAD);
    assert(!cache.staging.in_progress && cache.staging.staging_buf == NULL);
    assert(nexora_asset_cache_begin(&cache, "asset_big", NEXORA_ASSET_IMAGE, NEXORA_ASSET_MAX_BYTES + 1u, 512u, 65535u, 0u) == NEXORA_ERR_OUT_OF_MEMORY);
    assert(!cache.staging.in_progress && cache.staging.staging_buf == NULL);
    assert(nexora_asset_cache_begin(&cache, "asset_big", NEXORA_ASSET_IMAGE, 0xFFFFFFFFU, 1u, 1u, 0u) == NEXORA_ERR_OUT_OF_MEMORY);
    assert(!cache.staging.in_progress && cache.staging.staging_buf == NULL);

    /* 总长度与分块容量不一致。 */
    assert(nexora_asset_cache_begin(&cache, "asset_bad", NEXORA_ASSET_IMAGE, 100u, 1u, 50u, 0u) == NEXORA_ERR_BAD_PAYLOAD);
    assert(nexora_asset_cache_begin(&cache, "asset_bad", NEXORA_ASSET_IMAGE, 10u, 3u, 50u, 0u) == NEXORA_ERR_BAD_PAYLOAD);
    assert(!cache.staging.in_progress && cache.staging.staging_buf == NULL);

    /* 边界值：恰好等于上限允许分配。 */
    {
        uint32_t max_bytes = NEXORA_ASSET_MAX_BYTES;
        uint32_t chunk = (max_bytes + 511u) / 512u;
        assert(chunk > 0u && chunk <= 65535u);
        assert(nexora_asset_cache_begin(&cache, "asset_max", NEXORA_ASSET_RAW, max_bytes, (uint16_t)((max_bytes + chunk - 1u) / chunk), (uint16_t)chunk, 0u) == NEXORA_ERR_OK);
        assert(cache.staging.staging_buf != NULL);
        nexora_asset_cache_abort(&cache, "asset_max");
    }

    assert(nexora_asset_cache_begin(&cache, "asset_ok", NEXORA_ASSET_IMAGE, 4u, 1u, 4u, full_crc) == NEXORA_ERR_OK);
    uint8_t *staging = cache.staging.staging_buf;

    /* 非法 BEGIN 不影响当前合法传输。 */
    assert(nexora_asset_cache_begin(&cache, "asset_big", NEXORA_ASSET_IMAGE, 0xFFFFFFFFU, 1u, 1u, 0u) == NEXORA_ERR_OUT_OF_MEMORY);
    assert(cache.staging.staging_buf == staging);

    /* SEC-15: 非零长度的空指针。 */
    assert(nexora_asset_cache_write_chunk(&cache, "asset_ok", 0u, 0u, NULL, 4u) == NEXORA_ERR_BAD_PAYLOAD);
    assert(cache.staging.received_chunks == 0u);
    assert(nexora_asset_cache_write_chunk(&cache, "asset_ok", 0u, nexora_crc16_ccitt(NULL, 0u), NULL, 0u) == NEXORA_ERR_OK);

    assert(nexora_asset_cache_write_chunk(&cache, "asset_ok", 0u, nexora_crc16_ccitt(data, sizeof(data)), data, sizeof(data)) == NEXORA_ERR_OK);
    assert(nexora_asset_cache_write_chunk(&cache, "asset_ok", 1u, 0u, data, sizeof(data)) == NEXORA_ERR_ASSET_SEQ_ERROR);
    assert(nexora_asset_cache_commit(&cache, "asset_ok", full_crc) == NEXORA_ERR_OK);
    const nexora_asset_slot_t *active = nexora_asset_cache_get_active(&cache, "asset_ok");
    assert(active != NULL && active->size_bytes == 4u);

    /* 拒绝非法更新后保留已激活资源。 */
    assert(nexora_asset_cache_begin(&cache, "asset_ok", NEXORA_ASSET_IMAGE, 0u, 1u, 4u, 0u) != NEXORA_ERR_OK);
    assert(nexora_asset_cache_begin(&cache, "asset_ok", NEXORA_ASSET_IMAGE, NEXORA_ASSET_MAX_BYTES + 1u, 512u, 65535u, 0u) != NEXORA_ERR_OK);
    active = nexora_asset_cache_get_active(&cache, "asset_ok");
    assert(active != NULL && memcmp(active->data, data, sizeof(data)) == 0);

    nexora_asset_cache_deinit(&cache);
    printf("  [PASS] test_asset_cache_rejects_unsafe_input\n");
}

int main(void) {
    printf("Running nexora_debug_agent C11 host unit tests...\n");
    test_golden_frame_and_crc();
    test_widget_registry();
    test_streaming_parser_lvgl_queue_and_handshake();
    test_asset_cache_chunking_and_rollback();
    test_asset_cache_rejects_unsafe_input();
    printf("All nexora_debug_agent C tests passed!\n");
    return 0;
}
