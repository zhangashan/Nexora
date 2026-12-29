#include "nexora_debug_agent.h"
#include <string.h>

/* Little-Endian 读写辅助 */
static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_i16_le(uint8_t *p, int16_t v) {
    write_u16_le(p, (uint16_t)v);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static void write_i32_le(uint8_t *p, int32_t v) {
    write_u32_le(p, (uint32_t)v);
}

static bool read_lp_string(
    const uint8_t *buf,
    size_t buf_len,
    size_t *offset,
    char *out_str,
    size_t out_cap
) {
    if (*offset + 2u > buf_len) return false;
    uint16_t slen = read_u16_le(buf + *offset);
    *offset += 2u;
    if (*offset + slen > buf_len) return false;

    size_t copy_len = slen;
    if (copy_len >= out_cap) {
        copy_len = out_cap - 1u;
    }
    if (copy_len > 0u) {
        memcpy(out_str, buf + *offset, copy_len);
    }
    out_str[copy_len] = '\0';
    *offset += slen;
    return true;
}

static bool write_lp_string(uint8_t *buf, size_t cap, size_t *offset, const char *str) {
    size_t slen = str ? strlen(str) : 0u;
    if (*offset + 2u + slen > cap) return false;
    write_u16_le(buf + *offset, (uint16_t)slen);
    *offset += 2u;
    if (slen > 0u) {
        memcpy(buf + *offset, str, slen);
        *offset += slen;
    }
    return true;
}

static void agent_lock(nexora_debug_agent_t *agent) {
    if (agent->config.lock_fn) {
        agent->config.lock_fn(agent->config.mutex_ctx);
    }
}

static void agent_unlock(nexora_debug_agent_t *agent) {
    if (agent->config.unlock_fn) {
        agent->config.unlock_fn(agent->config.mutex_ctx);
    }
}

size_t nexora_frame_encode(
    uint8_t *out_buf,
    size_t out_capacity,
    uint8_t version,
    uint8_t flags,
    uint16_t msg_type,
    uint16_t seq,
    const uint8_t *payload,
    uint16_t payload_len
) {
    if (!out_buf || payload_len > NEXORA_PROTO_MAX_PAYLOAD_SIZE) {
        return 0u;
    }
    size_t total_len = NEXORA_PROTO_HEADER_SIZE + (size_t)payload_len + NEXORA_PROTO_CRC_SIZE;
    if (out_capacity < total_len) {
        return 0u;
    }

    out_buf[0] = NEXORA_PROTO_SOF_0;
    out_buf[1] = NEXORA_PROTO_SOF_1;
    out_buf[2] = version;
    out_buf[3] = flags;
    write_u16_le(out_buf + 4, msg_type);
    write_u16_le(out_buf + 6, seq);
    write_u16_le(out_buf + 8, payload_len);

    if (payload_len > 0u && payload) {
        memcpy(out_buf + NEXORA_PROTO_HEADER_SIZE, payload, payload_len);
    }

    uint16_t crc = nexora_crc16_ccitt(out_buf + 2, (NEXORA_PROTO_HEADER_SIZE - 2u) + (size_t)payload_len);
    write_u16_le(out_buf + NEXORA_PROTO_HEADER_SIZE + payload_len, crc);
    return total_len;
}

static bool send_frame_raw(
    nexora_debug_agent_t *agent,
    uint8_t flags,
    uint16_t msg_type,
    uint16_t seq,
    const uint8_t *payload,
    uint16_t payload_len
) {
    if (!agent->config.tx_write) return false;
    uint8_t frame_buf[NEXORA_PROTO_HEADER_SIZE + 512u + NEXORA_PROTO_CRC_SIZE];
    if (payload_len > 512u) return false;
    size_t len = nexora_frame_encode(
        frame_buf,
        sizeof(frame_buf),
        NEXORA_PROTO_VERSION,
        flags,
        msg_type,
        seq,
        payload,
        payload_len
    );
    if (len == 0u) return false;
    return agent->config.tx_write(frame_buf, len, agent->config.tx_ctx) >= 0;
}

static void send_ack(nexora_debug_agent_t *agent, uint16_t seq, nexora_error_code_t code) {
    uint8_t payload[4];
    write_u16_le(payload, seq);
    write_u16_le(payload + 2, (uint16_t)code);
    (void)send_frame_raw(agent, NEXORA_FLAG_IS_ACK, NEXORA_MSG_ACK, seq, payload, 4u);
}

static void send_nack(nexora_debug_agent_t *agent, uint16_t seq, nexora_error_code_t code, const char *msg) {
    uint8_t payload[128];
    size_t off = 4u;
    write_u16_le(payload, seq);
    write_u16_le(payload + 2, (uint16_t)code);
    (void)write_lp_string(payload, sizeof(payload), &off, msg ? msg : "");
    (void)send_frame_raw(
        agent,
        (uint8_t)(NEXORA_FLAG_IS_ACK | NEXORA_FLAG_ERROR),
        NEXORA_MSG_NACK,
        seq,
        payload,
        (uint16_t)off
    );
}

static bool enqueue_lvgl_cmd(nexora_debug_agent_t *agent, const nexora_lvgl_cmd_t *cmd) {
    bool ok = false;
    agent_lock(agent);
    if (agent->lvgl_queue.count < NEXORA_AGENT_QUEUE_CAPACITY) {
        agent->lvgl_queue.items[agent->lvgl_queue.tail] = *cmd;
        agent->lvgl_queue.tail = (agent->lvgl_queue.tail + 1u) % NEXORA_AGENT_QUEUE_CAPACITY;
        agent->lvgl_queue.count += 1u;
        ok = true;
    } else {
        agent->lvgl_queue.dropped += 1u;
    }
    agent_unlock(agent);
    return ok;
}

static bool dequeue_lvgl_cmd(nexora_debug_agent_t *agent, nexora_lvgl_cmd_t *out_cmd) {
    bool ok = false;
    agent_lock(agent);
    if (agent->lvgl_queue.count > 0u) {
        *out_cmd = agent->lvgl_queue.items[agent->lvgl_queue.head];
        agent->lvgl_queue.head = (agent->lvgl_queue.head + 1u) % NEXORA_AGENT_QUEUE_CAPACITY;
        agent->lvgl_queue.count -= 1u;
        ok = true;
    }
    agent_unlock(agent);
    return ok;
}

static void handle_decoded_frame(
    nexora_debug_agent_t *agent,
    uint8_t flags,
    uint16_t msg_type,
    uint16_t seq,
    const uint8_t *payload,
    uint16_t payload_len
) {
    size_t off = 0u;

    switch (msg_type) {
        case NEXORA_MSG_HEARTBEAT:
            if ((flags & NEXORA_FLAG_ACK_REQ) != 0u) {
                send_ack(agent, seq, NEXORA_ERR_OK);
            }
            break;

        case NEXORA_MSG_HANDSHAKE_REQ: {
            uint8_t resp[256];
            size_t roff = 0u;
            resp[roff++] = NEXORA_PROTO_VERSION;
            resp[roff++] = (uint8_t)agent->sync_mode;
            (void)write_lp_string(resp, sizeof(resp), &roff, agent->config.firmware_version);
            (void)write_lp_string(resp, sizeof(resp), &roff, agent->config.project_model_hash);
            (void)write_lp_string(resp, sizeof(resp), &roff, agent->config.asset_manifest_hash);
            (void)send_frame_raw(
                agent,
                NEXORA_FLAG_IS_ACK,
                NEXORA_MSG_HANDSHAKE_RESP,
                seq,
                resp,
                (uint16_t)roff
            );
            break;
        }

        case NEXORA_MSG_SET_SYNC_MODE: {
            if (payload_len < 2u) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "bad sync mode payload");
                break;
            }
            nexora_sync_mode_t next_mode =
                payload[0] == 1u ? NEXORA_SYNC_MODE_DESIGN_SYNC : NEXORA_SYNC_MODE_NORMAL_RUN;
            bool reset_temp = payload[1] != 0u;
            agent->sync_mode = next_mode;
            if (agent->config.callbacks.on_sync_mode_changed) {
                agent->config.callbacks.on_sync_mode_changed(
                    next_mode,
                    reset_temp,
                    agent->config.callbacks.user_ctx
                );
            }
            send_ack(agent, seq, NEXORA_ERR_OK);
            break;
        }

        case NEXORA_MSG_UI_SET_PROP: {
            nexora_lvgl_cmd_t cmd;
            memset(&cmd, 0, sizeof(cmd));
            cmd.msg_type = NEXORA_MSG_UI_SET_PROP;
            if (!read_lp_string(payload, payload_len, &off, cmd.widget_id, sizeof(cmd.widget_id)) ||
                !read_lp_string(payload, payload_len, &off, cmd.key_or_type, sizeof(cmd.key_or_type)) ||
                !read_lp_string(payload, payload_len, &off, cmd.json_value, sizeof(cmd.json_value))) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid UI_SET_PROP");
                break;
            }
            if (!enqueue_lvgl_cmd(agent, &cmd)) {
                send_nack(agent, seq, NEXORA_ERR_BUSY, "lvgl queue full");
                break;
            }
            send_ack(agent, seq, NEXORA_ERR_OK);
            break;
        }

        case NEXORA_MSG_UI_CREATE_WIDGET: {
            nexora_lvgl_cmd_t cmd;
            memset(&cmd, 0, sizeof(cmd));
            cmd.msg_type = NEXORA_MSG_UI_CREATE_WIDGET;
            if (!read_lp_string(payload, payload_len, &off, cmd.parent_id, sizeof(cmd.parent_id)) ||
                !read_lp_string(payload, payload_len, &off, cmd.widget_id, sizeof(cmd.widget_id)) ||
                !read_lp_string(payload, payload_len, &off, cmd.key_or_type, sizeof(cmd.key_or_type)) ||
                off + 2u > payload_len) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid UI_CREATE_WIDGET");
                break;
            }
            cmd.index = read_u16_le(payload + off);
            off += 2u;
            if (!read_lp_string(payload, payload_len, &off, cmd.json_value, sizeof(cmd.json_value))) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid UI_CREATE_WIDGET props");
                break;
            }
            if (!enqueue_lvgl_cmd(agent, &cmd)) {
                send_nack(agent, seq, NEXORA_ERR_BUSY, "lvgl queue full");
                break;
            }
            send_ack(agent, seq, NEXORA_ERR_OK);
            break;
        }

        case NEXORA_MSG_UI_DELETE_WIDGET: {
            nexora_lvgl_cmd_t cmd;
            memset(&cmd, 0, sizeof(cmd));
            cmd.msg_type = NEXORA_MSG_UI_DELETE_WIDGET;
            if (!read_lp_string(payload, payload_len, &off, cmd.widget_id, sizeof(cmd.widget_id))) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid UI_DELETE_WIDGET");
                break;
            }
            if (!enqueue_lvgl_cmd(agent, &cmd)) {
                send_nack(agent, seq, NEXORA_ERR_BUSY, "lvgl queue full");
                break;
            }
            send_ack(agent, seq, NEXORA_ERR_OK);
            break;
        }

        case NEXORA_MSG_UI_SWITCH_PAGE: {
            nexora_lvgl_cmd_t cmd;
            memset(&cmd, 0, sizeof(cmd));
            cmd.msg_type = NEXORA_MSG_UI_SWITCH_PAGE;
            if (!read_lp_string(payload, payload_len, &off, cmd.widget_id, sizeof(cmd.widget_id))) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid UI_SWITCH_PAGE");
                break;
            }
            if (!enqueue_lvgl_cmd(agent, &cmd)) {
                send_nack(agent, seq, NEXORA_ERR_BUSY, "lvgl queue full");
                break;
            }
            send_ack(agent, seq, NEXORA_ERR_OK);
            break;
        }

        case NEXORA_MSG_ASSET_TRANSFER_BEGIN: {
            char asset_id[NEXORA_ASSET_ID_MAX_LEN];
            if (!read_lp_string(payload, payload_len, &off, asset_id, sizeof(asset_id)) ||
                off + 13u > payload_len) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid ASSET_BEGIN");
                break;
            }
            nexora_asset_kind_t kind = (nexora_asset_kind_t)payload[off++];
            uint32_t total_bytes = read_u32_le(payload + off); off += 4u;
            uint16_t total_chunks = read_u16_le(payload + off); off += 2u;
            uint16_t chunk_size = read_u16_le(payload + off); off += 2u;
            uint32_t full_crc32 = read_u32_le(payload + off);

            nexora_error_code_t err = nexora_asset_cache_begin(
                &agent->assets, asset_id, kind, total_bytes, total_chunks, chunk_size, full_crc32
            );
            if (err == NEXORA_ERR_OK) {
                send_ack(agent, seq, NEXORA_ERR_OK);
            } else {
                send_nack(agent, seq, err, "asset begin failed");
            }
            break;
        }

        case NEXORA_MSG_ASSET_TRANSFER_CHUNK: {
            char asset_id[NEXORA_ASSET_ID_MAX_LEN];
            if (!read_lp_string(payload, payload_len, &off, asset_id, sizeof(asset_id)) ||
                off + 4u > payload_len) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid ASSET_CHUNK");
                break;
            }
            uint16_t chunk_index = read_u16_le(payload + off); off += 2u;
            uint16_t chunk_crc16 = read_u16_le(payload + off); off += 2u;
            const uint8_t *chunk_data = payload + off;
            size_t chunk_len = (size_t)payload_len - off;

            nexora_error_code_t err = nexora_asset_cache_write_chunk(
                &agent->assets, asset_id, chunk_index, chunk_crc16, chunk_data, chunk_len
            );
            if (err == NEXORA_ERR_OK) {
                send_ack(agent, seq, NEXORA_ERR_OK);
            } else {
                send_nack(agent, seq, err, "asset chunk error");
            }
            break;
        }

        case NEXORA_MSG_ASSET_TRANSFER_COMMIT: {
            char asset_id[NEXORA_ASSET_ID_MAX_LEN];
            if (!read_lp_string(payload, payload_len, &off, asset_id, sizeof(asset_id)) ||
                off + 4u > payload_len) {
                send_nack(agent, seq, NEXORA_ERR_BAD_PAYLOAD, "invalid ASSET_COMMIT");
                break;
            }
            uint32_t full_crc32 = read_u32_le(payload + off);
            nexora_error_code_t err = nexora_asset_cache_commit(&agent->assets, asset_id, full_crc32);
            if (err == NEXORA_ERR_OK) {
                if (agent->config.callbacks.on_asset_committed) {
                    const nexora_asset_slot_t *slot = nexora_asset_cache_get_active(&agent->assets, asset_id);
                    if (slot) {
                        agent->config.callbacks.on_asset_committed(slot, agent->config.callbacks.user_ctx);
                    }
                }
                send_ack(agent, seq, NEXORA_ERR_OK);
            } else {
                send_nack(agent, seq, err, "asset commit crc mismatch");
            }
            break;
        }

        case NEXORA_MSG_ASSET_TRANSFER_ABORT: {
            char asset_id[NEXORA_ASSET_ID_MAX_LEN];
            if (read_lp_string(payload, payload_len, &off, asset_id, sizeof(asset_id))) {
                nexora_asset_cache_abort(&agent->assets, asset_id);
            } else {
                nexora_asset_cache_abort(&agent->assets, NULL);
            }
            break;
        }

        default:
            if ((flags & NEXORA_FLAG_ACK_REQ) != 0u) {
                send_nack(agent, seq, NEXORA_ERR_UNKNOWN_MSG, "unknown msg_type");
            }
            break;
    }
}

void nexora_debug_agent_init(nexora_debug_agent_t *agent, const nexora_agent_config_t *config) {
    if (!agent) return;
    memset(agent, 0, sizeof(*agent));
    if (config) {
        agent->config = *config;
    }
    agent->sync_mode = NEXORA_SYNC_MODE_NORMAL_RUN;
    agent->next_tx_seq = 1u;
    nexora_widget_registry_init(&agent->widgets);
    nexora_asset_cache_init(&agent->assets);
}

void nexora_debug_agent_deinit(nexora_debug_agent_t *agent) {
    if (!agent) return;
    nexora_asset_cache_deinit(&agent->assets);
}

size_t nexora_debug_agent_feed_bytes(
    nexora_debug_agent_t *agent,
    const uint8_t *data,
    size_t len
) {
    if (!agent || !data || len == 0u) return 0u;

    size_t frames_dispatched = 0u;
    nexora_frame_parser_t *p = &agent->parser;

    for (size_t i = 0; i < len; ++i) {
        uint8_t b = data[i];

        switch (p->state) {
            case NEXORA_PARSE_WAIT_SOF0:
                if (b == NEXORA_PROTO_SOF_0) {
                    p->header_buf[0] = b;
                    p->state = NEXORA_PARSE_WAIT_SOF1;
                }
                break;

            case NEXORA_PARSE_WAIT_SOF1:
                if (b == NEXORA_PROTO_SOF_1) {
                    p->header_buf[1] = b;
                    p->header_pos = 2u;
                    p->state = NEXORA_PARSE_READ_HEADER;
                } else if (b == NEXORA_PROTO_SOF_0) {
                    p->header_buf[0] = b;
                    p->state = NEXORA_PARSE_WAIT_SOF1;
                } else {
                    p->state = NEXORA_PARSE_WAIT_SOF0;
                }
                break;

            case NEXORA_PARSE_READ_HEADER:
                p->header_buf[p->header_pos++] = b;
                if (p->header_pos == NEXORA_PROTO_HEADER_SIZE) {
                    p->msg_type = read_u16_le(p->header_buf + 4);
                    p->seq = read_u16_le(p->header_buf + 6);
                    p->payload_len = read_u16_le(p->header_buf + 8);

                    if (p->payload_len > NEXORA_PROTO_MAX_PAYLOAD_SIZE) {
                        p->crc_errors += 1u;
                        p->state = NEXORA_PARSE_WAIT_SOF0;
                    } else if (p->payload_len == 0u) {
                        p->crc_pos = 0u;
                        p->state = NEXORA_PARSE_READ_CRC;
                    } else {
                        p->payload_pos = 0u;
                        p->state = NEXORA_PARSE_READ_PAYLOAD;
                    }
                }
                break;

            case NEXORA_PARSE_READ_PAYLOAD:
                p->payload_buf[p->payload_pos++] = b;
                if (p->payload_pos == p->payload_len) {
                    p->crc_pos = 0u;
                    p->state = NEXORA_PARSE_READ_CRC;
                }
                break;

            case NEXORA_PARSE_READ_CRC:
                p->crc_buf[p->crc_pos++] = b;
                if (p->crc_pos == NEXORA_PROTO_CRC_SIZE) {
                    uint16_t received_crc = read_u16_le(p->crc_buf);
                    /* 计算 [2..9] + payload 的 CRC16-CCITT */
                    uint16_t crc = 0xFFFFu;
                    for (size_t k = 2u; k < NEXORA_PROTO_HEADER_SIZE; ++k) {
                        crc = (uint16_t)(crc ^ (uint16_t)((uint32_t)p->header_buf[k] << 8));
                        for (int bit = 0; bit < 8; ++bit) {
                            crc = (crc & 0x8000u) ? (uint16_t)(((uint32_t)crc << 1) ^ 0x1021u) : (uint16_t)((uint32_t)crc << 1);
                        }
                    }
                    for (size_t k = 0u; k < p->payload_len; ++k) {
                        crc = (uint16_t)(crc ^ (uint16_t)((uint32_t)p->payload_buf[k] << 8));
                        for (int bit = 0; bit < 8; ++bit) {
                            crc = (crc & 0x8000u) ? (uint16_t)(((uint32_t)crc << 1) ^ 0x1021u) : (uint16_t)((uint32_t)crc << 1);
                        }
                    }

                    p->state = NEXORA_PARSE_WAIT_SOF0;

                    if (crc == received_crc) {
                        p->frames_ok += 1u;
                        frames_dispatched += 1u;
                        handle_decoded_frame(
                            agent,
                            p->header_buf[3],
                            p->msg_type,
                            p->seq,
                            p->payload_buf,
                            p->payload_len
                        );
                    } else {
                        p->crc_errors += 1u;
                        send_nack(agent, p->seq, NEXORA_ERR_BAD_PAYLOAD, "crc16 mismatch");
                    }
                }
                break;
        }
    }

    return frames_dispatched;
}

size_t nexora_debug_agent_process_lvgl(nexora_debug_agent_t *agent) {
    if (!agent) return 0u;
    size_t processed = 0u;
    nexora_lvgl_cmd_t cmd;

    while (dequeue_lvgl_cmd(agent, &cmd)) {
        processed += 1u;
        switch (cmd.msg_type) {
            case NEXORA_MSG_UI_SET_PROP:
                if (agent->config.callbacks.on_ui_set_prop) {
                    lv_obj_t *obj = nexora_widget_registry_find_by_id(&agent->widgets, cmd.widget_id);
                    agent->config.callbacks.on_ui_set_prop(
                        cmd.widget_id,
                        cmd.key_or_type,
                        cmd.json_value,
                        obj,
                        agent->config.callbacks.user_ctx
                    );
                }
                break;

            case NEXORA_MSG_UI_CREATE_WIDGET:
                if (agent->config.callbacks.on_ui_create_widget) {
                    agent->config.callbacks.on_ui_create_widget(
                        cmd.parent_id,
                        cmd.widget_id,
                        cmd.key_or_type,
                        cmd.index,
                        cmd.json_value,
                        agent->config.callbacks.user_ctx
                    );
                }
                break;

            case NEXORA_MSG_UI_DELETE_WIDGET:
                if (agent->config.callbacks.on_ui_delete_widget) {
                    lv_obj_t *obj = nexora_widget_registry_find_by_id(&agent->widgets, cmd.widget_id);
                    agent->config.callbacks.on_ui_delete_widget(
                        cmd.widget_id,
                        obj,
                        agent->config.callbacks.user_ctx
                    );
                }
                (void)nexora_widget_registry_unregister(&agent->widgets, cmd.widget_id);
                break;

            case NEXORA_MSG_UI_SWITCH_PAGE:
                if (agent->config.callbacks.on_ui_switch_page) {
                    agent->config.callbacks.on_ui_switch_page(
                        cmd.widget_id,
                        agent->config.callbacks.user_ctx
                    );
                }
                break;

            default:
                break;
        }
    }

    return processed;
}

bool nexora_debug_agent_report_touch(
    nexora_debug_agent_t *agent,
    const char *widget_id,
    nexora_touch_event_type_t event_type,
    int16_t x,
    int16_t y,
    int32_t value,
    uint32_t timestamp_ms
) {
    if (!agent || !widget_id) return false;
    uint8_t payload[128];
    size_t off = 0u;
    if (!write_lp_string(payload, sizeof(payload), &off, widget_id)) return false;
    if (off + 13u > sizeof(payload)) return false;

    payload[off++] = (uint8_t)event_type;
    write_i16_le(payload + off, x); off += 2u;
    write_i16_le(payload + off, y); off += 2u;
    write_i32_le(payload + off, value); off += 4u;
    write_u32_le(payload + off, timestamp_ms); off += 4u;

    uint16_t seq = agent->next_tx_seq++;
    return send_frame_raw(agent, NEXORA_FLAG_NONE, NEXORA_MSG_TOUCH_EVENT_REPORT, seq, payload, (uint16_t)off);
}

bool nexora_debug_agent_report_memory_stats(
    nexora_debug_agent_t *agent,
    const nexora_memory_stats_t *stats
) {
    if (!agent || !stats) return false;
    uint8_t payload[37];
    size_t off = 0u;
    write_u32_le(payload + off, stats->heap_free_bytes); off += 4u;
    write_u32_le(payload + off, stats->heap_total_bytes); off += 4u;
    write_u32_le(payload + off, stats->heap_min_free_bytes); off += 4u;
    write_u32_le(payload + off, stats->psram_free_bytes); off += 4u;
    write_u32_le(payload + off, stats->psram_total_bytes); off += 4u;
    write_u32_le(payload + off, stats->flash_used_bytes); off += 4u;
    write_u32_le(payload + off, stats->flash_total_bytes); off += 4u;
    write_u16_le(payload + off, stats->task_count); off += 2u;
    write_u16_le(payload + off, stats->timer_count); off += 2u;
    write_u32_le(payload + off, stats->uptime_ms); off += 4u;
    payload[off++] = stats->reset_reason;

    uint16_t seq = agent->next_tx_seq++;
    return send_frame_raw(agent, NEXORA_FLAG_NONE, NEXORA_MSG_MEMORY_STATS_REPORT, seq, payload, (uint16_t)off);
}

bool nexora_debug_agent_send_heartbeat(nexora_debug_agent_t *agent) {
    if (!agent) return false;
    uint16_t seq = agent->next_tx_seq++;
    return send_frame_raw(agent, NEXORA_FLAG_NONE, NEXORA_MSG_HEARTBEAT, seq, NULL, 0u);
}
