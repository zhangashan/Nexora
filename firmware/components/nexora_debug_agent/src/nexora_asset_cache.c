#include "nexora_asset_cache.h"
#include <stdlib.h>
#include <string.h>

static void safe_copy_asset_id(char *dst, const char *src) {
    size_t len = src ? strlen(src) : 0u;
    if (len >= NEXORA_ASSET_ID_MAX_LEN) {
        len = NEXORA_ASSET_ID_MAX_LEN - 1u;
    }
    if (len > 0u) {
        memcpy(dst, src, len);
    }
    dst[len] = '\0';
}

static void clear_staging(nexora_asset_cache_t *cache) {
    if (cache->staging.staging_buf) {
        free(cache->staging.staging_buf);
        cache->staging.staging_buf = NULL;
    }
    memset(&cache->staging, 0, sizeof(cache->staging));
}

void nexora_asset_cache_init(nexora_asset_cache_t *cache) {
    if (!cache) return;
    memset(cache, 0, sizeof(*cache));
}

void nexora_asset_cache_deinit(nexora_asset_cache_t *cache) {
    if (!cache) return;
    clear_staging(cache);
    for (size_t i = 0; i < NEXORA_ASSET_MAX_SLOTS; ++i) {
        if (cache->slots[i].data) {
            free(cache->slots[i].data);
            cache->slots[i].data = NULL;
        }
        cache->slots[i].active = false;
    }
}

nexora_error_code_t nexora_asset_cache_begin(
    nexora_asset_cache_t *cache,
    const char *asset_id,
    nexora_asset_kind_t kind,
    uint32_t total_bytes,
    uint16_t total_chunks,
    uint16_t chunk_size,
    uint32_t expected_crc32
) {
    if (!cache || !asset_id || asset_id[0] == '\0' || total_chunks == 0u || chunk_size == 0u) {
        return NEXORA_ERR_BAD_PAYLOAD;
    }
    if (total_chunks > NEXORA_ASSET_MAX_CHUNKS) {
        return NEXORA_ERR_OUT_OF_MEMORY;
    }
    if (total_bytes == 0U) {
        return NEXORA_ERR_BAD_PAYLOAD;
    }
    if (total_bytes > NEXORA_ASSET_MAX_BYTES) {
        return NEXORA_ERR_OUT_OF_MEMORY;
    }

    /* uint16_t * uint16_t 不会超过 32 位；仍使用 64 位避免整数提升差异。 */
    uint64_t capacity64 = (uint64_t)total_chunks * (uint64_t)chunk_size;
    if (capacity64 > UINT32_MAX) {
        return NEXORA_ERR_OUT_OF_MEMORY;
    }
#if SIZE_MAX < UINT32_MAX
    if ((uint64_t)total_bytes > (uint64_t)SIZE_MAX) {
        return NEXORA_ERR_OUT_OF_MEMORY;
    }
#endif
    if ((uint64_t)total_bytes > capacity64 ||
        (uint64_t)total_bytes <= capacity64 - (uint64_t)chunk_size) {
        /* 最后一个分块之前的分块必须包含实际数据。 */
        return NEXORA_ERR_BAD_PAYLOAD;
    }

    clear_staging(cache);

    size_t alloc_size = (size_t)total_bytes;
    uint8_t *buf = (uint8_t *)malloc(alloc_size);
    if (!buf) {
        return NEXORA_ERR_OUT_OF_MEMORY;
    }
    memset(buf, 0, alloc_size);

    cache->staging.in_progress = true;
    safe_copy_asset_id(cache->staging.asset_id, asset_id);
    cache->staging.kind = kind;
    cache->staging.total_bytes = total_bytes;
    cache->staging.total_chunks = total_chunks;
    cache->staging.chunk_size = chunk_size;
    cache->staging.expected_crc32 = expected_crc32;
    cache->staging.staging_buf = buf;
    cache->staging.received_chunks = 0u;
    return NEXORA_ERR_OK;
}

nexora_error_code_t nexora_asset_cache_write_chunk(
    nexora_asset_cache_t *cache,
    const char *asset_id,
    uint16_t chunk_index,
    uint16_t expected_chunk_crc16,
    const uint8_t *data,
    size_t data_len
) {
    if (data == NULL && data_len > 0U) {
        return NEXORA_ERR_BAD_PAYLOAD;
    }
    if (!cache || !asset_id || !cache->staging.in_progress) {
        return NEXORA_ERR_ASSET_SEQ_ERROR;
    }
    if (strcmp(cache->staging.asset_id, asset_id) != 0) {
        return NEXORA_ERR_ASSET_SEQ_ERROR;
    }
    if (chunk_index >= cache->staging.total_chunks ||
        chunk_index >= NEXORA_ASSET_MAX_CHUNKS) {
        return NEXORA_ERR_ASSET_SEQ_ERROR;
    }

    uint16_t actual_crc = nexora_crc16_ccitt(data, data_len);
    if (actual_crc != expected_chunk_crc16) {
        return NEXORA_ERR_ASSET_CRC_MISMATCH;
    }

    uint64_t offset64 = (uint64_t)chunk_index * (uint64_t)cache->staging.chunk_size;
    if (offset64 > (uint64_t)cache->staging.total_bytes ||
        cache->staging.staging_buf == NULL ||
        cache->staging.total_bytes > NEXORA_ASSET_MAX_BYTES) {
        return NEXORA_ERR_BAD_PAYLOAD;
    }
    uint32_t offset = (uint32_t)offset64;
    if (data_len > (size_t)(cache->staging.total_bytes - offset)) {
        return NEXORA_ERR_BAD_PAYLOAD;
    }

    if (data_len > 0u) {
        memcpy(cache->staging.staging_buf + offset, data, data_len);
    }

    uint8_t mask = (uint8_t)(1u << (chunk_index & 7u));
    size_t byte_idx = (size_t)(chunk_index >> 3u);
    if ((cache->staging.chunk_bitmap[byte_idx] & mask) == 0u) {
        cache->staging.chunk_bitmap[byte_idx] |= mask;
        cache->staging.received_chunks += 1u;
    }

    return NEXORA_ERR_OK;
}

nexora_error_code_t nexora_asset_cache_commit(
    nexora_asset_cache_t *cache,
    const char *asset_id,
    uint32_t expected_crc32
) {
    if (!cache || !asset_id || !cache->staging.in_progress) {
        return NEXORA_ERR_ASSET_SEQ_ERROR;
    }
    if (strcmp(cache->staging.asset_id, asset_id) != 0) {
        return NEXORA_ERR_ASSET_SEQ_ERROR;
    }
    if (cache->staging.received_chunks != cache->staging.total_chunks) {
        clear_staging(cache);
        return NEXORA_ERR_ASSET_SEQ_ERROR;
    }

    uint32_t actual_crc32 = nexora_crc32(cache->staging.staging_buf, cache->staging.total_bytes);
    if (actual_crc32 != expected_crc32 || actual_crc32 != cache->staging.expected_crc32) {
        /* 校验失败直接回滚暂存区，绝不影响已激活的旧资源 */
        clear_staging(cache);
        return NEXORA_ERR_ASSET_CRC_MISMATCH;
    }

    size_t target_idx = NEXORA_ASSET_MAX_SLOTS;
    for (size_t i = 0; i < NEXORA_ASSET_MAX_SLOTS; ++i) {
        if (cache->slots[i].active && strcmp(cache->slots[i].asset_id, asset_id) == 0) {
            target_idx = i;
            break;
        }
        if (!cache->slots[i].active && target_idx == NEXORA_ASSET_MAX_SLOTS) {
            target_idx = i;
        }
    }

    if (target_idx == NEXORA_ASSET_MAX_SLOTS) {
        clear_staging(cache);
        return NEXORA_ERR_OUT_OF_MEMORY;
    }

    /* 原子切换：先保存新指针，再释放旧数据 */
    uint8_t *old_data = cache->slots[target_idx].data;
    safe_copy_asset_id(cache->slots[target_idx].asset_id, asset_id);
    cache->slots[target_idx].kind = cache->staging.kind;
    cache->slots[target_idx].data = cache->staging.staging_buf;
    cache->slots[target_idx].size_bytes = cache->staging.total_bytes;
    cache->slots[target_idx].crc32 = actual_crc32;
    cache->slots[target_idx].active = true;

    cache->staging.staging_buf = NULL;
    clear_staging(cache);

    if (old_data) {
        free(old_data);
    }

    return NEXORA_ERR_OK;
}

void nexora_asset_cache_abort(nexora_asset_cache_t *cache, const char *asset_id) {
    if (!cache || !cache->staging.in_progress) return;
    if (!asset_id || strcmp(cache->staging.asset_id, asset_id) == 0) {
        clear_staging(cache);
    }
}

const nexora_asset_slot_t *nexora_asset_cache_get_active(
    const nexora_asset_cache_t *cache,
    const char *asset_id
) {
    if (!cache || !asset_id) return NULL;
    for (size_t i = 0; i < NEXORA_ASSET_MAX_SLOTS; ++i) {
        if (cache->slots[i].active && strcmp(cache->slots[i].asset_id, asset_id) == 0) {
            return &cache->slots[i];
        }
    }
    return NULL;
}
