#pragma once

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Nexora 二进制在线调试协议帧头约定 (Little-Endian)
 * 必须与 packages/core-model/src/protocol.ts 及 docs/CONTRACTS.md 保持字节级一致。
 *
 * [0..1]   SOF: 0xAA 0x55
 * [2]      version: uint8_t (0x01)
 * [3]      flags: uint8_t (bit0=ACK_REQ, bit1=IS_ACK, bit2=FRAGMENTED, bit3=ERROR)
 * [4..5]   msg_type: uint16_t LE
 * [6..7]   seq: uint16_t LE
 * [8..9]   payload_len: uint16_t LE
 * [10..N]  payload: uint8_t[payload_len]
 * [N+1..N+2] crc16: uint16_t LE (CRC-16/CCITT-FALSE over bytes [2..10+payload_len-1])
 */

#define NEXORA_PROTO_SOF_0             0xAAu
#define NEXORA_PROTO_SOF_1             0x55u
#define NEXORA_PROTO_VERSION           0x01u
#define NEXORA_PROTO_HEADER_SIZE       10u
#define NEXORA_PROTO_CRC_SIZE          2u
#define NEXORA_PROTO_MAX_PAYLOAD_SIZE  4096u

/* 帧标志位 */
#define NEXORA_FLAG_NONE               0x00u
#define NEXORA_FLAG_ACK_REQ            0x01u
#define NEXORA_FLAG_IS_ACK             0x02u
#define NEXORA_FLAG_FRAGMENTED         0x04u
#define NEXORA_FLAG_ERROR              0x08u

/* 消息类型枚举 */
typedef enum {
    NEXORA_MSG_HEARTBEAT            = 0x0001,
    NEXORA_MSG_HANDSHAKE_REQ        = 0x0002,
    NEXORA_MSG_HANDSHAKE_RESP       = 0x0003,
    NEXORA_MSG_SET_SYNC_MODE        = 0x0004,
    NEXORA_MSG_DEVICE_INFO_REQ      = 0x0005,
    NEXORA_MSG_DEVICE_INFO_RESP     = 0x0006,

    NEXORA_MSG_UI_SET_PROP          = 0x0101,
    NEXORA_MSG_UI_CREATE_WIDGET     = 0x0102,
    NEXORA_MSG_UI_DELETE_WIDGET     = 0x0103,
    NEXORA_MSG_UI_SWITCH_PAGE       = 0x0104,
    NEXORA_MSG_UI_FULL_SYNC_BEGIN   = 0x0105,
    NEXORA_MSG_UI_FULL_SYNC_END     = 0x0106,

    NEXORA_MSG_ASSET_TRANSFER_BEGIN  = 0x0201,
    NEXORA_MSG_ASSET_TRANSFER_CHUNK  = 0x0202,
    NEXORA_MSG_ASSET_TRANSFER_COMMIT = 0x0203,
    NEXORA_MSG_ASSET_TRANSFER_ABORT  = 0x0204,

    NEXORA_MSG_VAR_SUBSCRIBE        = 0x0301,
    NEXORA_MSG_VAR_VALUE_REPORT     = 0x0302,
    NEXORA_MSG_VAR_SET_VALUE        = 0x0303,

    NEXORA_MSG_TOUCH_EVENT_REPORT   = 0x0401,
    NEXORA_MSG_GPIO_STATE_REPORT    = 0x0402,
    NEXORA_MSG_MEMORY_STATS_REPORT  = 0x0403,

    NEXORA_MSG_LOG_RECORD           = 0x0501,
    NEXORA_MSG_CRASH_REPORT         = 0x0502,

    NEXORA_MSG_ACK                  = 0xFF00,
    NEXORA_MSG_NACK                 = 0xFF01
} nexora_msg_type_t;

typedef struct __attribute__((packed)) {
    uint8_t  sof[2];
    uint8_t  version;
    uint8_t  flags;
    uint16_t msg_type;
    uint16_t seq;
    uint16_t payload_len;
} nexora_frame_header_t;

static inline uint16_t nexora_crc16_ccitt(const uint8_t *data, size_t len) {
    uint16_t crc = 0xFFFFu;
    for (size_t i = 0; i < len; ++i) {
        crc ^= (uint16_t)data[i] << 8;
        for (int bit = 0; bit < 8; ++bit) {
            if ((crc & 0x8000u) != 0u) {
                crc = (uint16_t)((crc << 1) ^ 0x1021u);
            } else {
                crc = (uint16_t)(crc << 1);
            }
        }
    }
    return crc;
}

#ifdef __cplusplus
}
#endif
