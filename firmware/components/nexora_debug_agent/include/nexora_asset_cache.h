#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "nexora_debug_protocol.h"

#ifdef __cplusplus
extern "C" {
#endif

#define NEXORA_ASSET_ID_MAX_LEN 64u
#define NEXORA_ASSET_MAX_SLOTS  16u
#define NEXORA_ASSET_MAX_CHUNKS 512u

#ifndef NEXORA_ASSET_MAX_BYTES
#define NEXORA_ASSET_MAX_BYTES (4U * 1024U * 1024U)
#endif

typedef struct {
    char asset_id[NEXORA_ASSET_ID_MAX_LEN];
    nexora_asset_kind_t kind;
    uint8_t *data;
    uint32_t size_bytes;
    uint32_t crc32;
    bool active;
} nexora_asset_slot_t;

typedef struct {
    bool in_progress;
    char asset_id[NEXORA_ASSET_ID_MAX_LEN];
    nexora_asset_kind_t kind;
    uint32_t total_bytes;
    uint16_t total_chunks;
    uint16_t chunk_size;
    uint32_t expected_crc32;
    uint8_t *staging_buf;
    uint8_t chunk_bitmap[(NEXORA_ASSET_MAX_CHUNKS + 7u) / 8u];
    uint16_t received_chunks;
} nexora_asset_staging_t;

typedef struct {
    nexora_asset_slot_t slots[NEXORA_ASSET_MAX_SLOTS];
    nexora_asset_staging_t staging;
} nexora_asset_cache_t;

void nexora_asset_cache_init(nexora_asset_cache_t *cache);
void nexora_asset_cache_deinit(nexora_asset_cache_t *cache);

nexora_error_code_t nexora_asset_cache_begin(
    nexora_asset_cache_t *cache,
    const char *asset_id,
    nexora_asset_kind_t kind,
    uint32_t total_bytes,
    uint16_t total_chunks,
    uint16_t chunk_size,
    uint32_t expected_crc32
);

nexora_error_code_t nexora_asset_cache_write_chunk(
    nexora_asset_cache_t *cache,
    const char *asset_id,
    uint16_t chunk_index,
    uint16_t expected_chunk_crc16,
    const uint8_t *data,
    size_t data_len
);

nexora_error_code_t nexora_asset_cache_commit(
    nexora_asset_cache_t *cache,
    const char *asset_id,
    uint32_t expected_crc32
);

void nexora_asset_cache_abort(nexora_asset_cache_t *cache, const char *asset_id);

const nexora_asset_slot_t *nexora_asset_cache_get_active(
    const nexora_asset_cache_t *cache,
    const char *asset_id
);

#ifdef __cplusplus
}
#endif
