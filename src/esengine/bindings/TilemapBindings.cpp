// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#ifdef ES_ENABLE_TILEMAP

#include "TilemapBindings.hpp"

#include "ActiveContext.hpp"
#include "BoundarySpan.hpp"
#include "../tilemap/TilemapWorlds.hpp"
#include "../tilemap/ChunkBlob.hpp"
#include "../renderer/frame/RenderContext.hpp"
#include "../renderer/frame/RenderFrame.hpp"
#include "../renderer/draw/ImmediateDraw.hpp"
#include "../renderer/draw/CustomGeometry.hpp"
#include "../renderer/frame/PostProcessPipeline.hpp"
#include "../resource/ResourceManager.hpp"
#include "../ecs/TransformSystem.hpp"

#include <algorithm>
#include <array>
#include <cstring>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace esengine {

namespace {

void initLayer(tilemap::TilemapSystem& map, u32 entity, u32 width, u32 height,
                       f32 tileWidth, f32 tileHeight) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.initLayer(e, width, height, tileWidth, tileHeight);
}

void initInfinite(tilemap::TilemapSystem& map, u32 entity, f32 tileWidth, f32 tileHeight) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    // Idempotent for the chunk store, but always reconcile the tile size: the scene
    // loader's importChunks auto-creates the layer with a placeholder size before the
    // sync knows the component's cellSize, and the renderer derives UVs from tile_width.
    if (auto* layer = map.getLayerDataMut(e)) {
        layer->tile_width = tileWidth;
        layer->tile_height = tileHeight;
        layer->infinite = true;
        return;
    }
    map.initInfiniteLayer(e, tileWidth, tileHeight);
}

void destroyLayer(tilemap::TilemapSystem& map, u32 entity) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.destroyLayer(e);
}

void setTile(tilemap::TilemapSystem& map, u32 entity, i32 x, i32 y, u32 tileId) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    map.setTile(e, x, y, static_cast<u16>(tileId));
}

u32 getTile(tilemap::TilemapSystem& map, u32 entity, i32 x, i32 y) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return 0;
    return map.getTile(e, x, y);
}

void fillRect(tilemap::TilemapSystem& map, u32 entity, i32 x, i32 y,
                      u32 w, u32 h, u32 tileId) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    map.fillRect(e, x, y, w, h, static_cast<u16>(tileId));
}

void setTiles(tilemap::TilemapSystem& map, u32 entity, uintptr_t tilesPtr, u32 count) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    const auto* tiles = count ? boundarySpan<u16>(tilesPtr, count, "tilemap_setTiles") : nullptr;
    if (count && !tiles) return;
    map.setTiles(e, tiles, count);
}

// Multi-tileset table: `count` slots, each SLOT_STRIDE packed u32
// [first_id | tile_count << 16 | use_layer_atlas << 31, textureHandle, columns, margin, spacing, extrude].
// Empty table reverts the layer to its single tileset.
void setTilesets(tilemap::TilemapSystem& map, u32 entity, uintptr_t dataPtr, u32 count) {
    // The SDK's TILESET_SLOT_STRIDE. No generator spans this boundary, so the
    // field list above is the contract and this number is the other half of it.
    constexpr u32 SLOT_STRIDE = 6;
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    const auto* d = count
        ? boundarySpan<u32>(dataPtr, static_cast<u64>(count) * SLOT_STRIDE, "tilemap_setTilesets")
        : nullptr;
    if (count && !d) return;
    std::vector<tilemap::TilesetSlot> slots;
    slots.reserve(count);
    for (u32 i = 0; i < count; ++i) {
        tilemap::TilesetSlot slot;
        const u32 range = d[i * SLOT_STRIDE + 0];
        slot.first_id = static_cast<u16>(range);
        slot.tile_count = static_cast<u16>((range >> 16) & tilemap::TILE_ID_MASK);
        slot.use_layer_atlas = (range & 0x80000000u) != 0;
        slot.texture_handle = d[i * SLOT_STRIDE + 1];
        slot.columns = d[i * SLOT_STRIDE + 2];
        slot.margin = d[i * SLOT_STRIDE + 3];
        slot.spacing = d[i * SLOT_STRIDE + 4];
        slot.extrude = d[i * SLOT_STRIDE + 5];
        slots.push_back(slot);
    }
    map.setTilesets(e, std::move(slots));
}

bool hasLayer(tilemap::TilemapSystem& map, u32 entity) {
    return map.hasLayer(Entity::fromRaw(entity));
}

u32 getEditRevision(tilemap::TilemapSystem& map, u32 entity) {
    const auto* layer = map.getLayerData(Entity::fromRaw(entity));
    return layer ? layer->edit_revision : 0;
}

u32 getGeneration(tilemap::TilemapSystem& map, u32 entity) {
    const auto* layer = map.getLayerData(Entity::fromRaw(entity));
    return layer ? layer->generation : 0;
}

u32 readChunkIndex(tilemap::TilemapSystem& map, u32 entity, uintptr_t rowsPtr, u32 capacity) {
    const auto* layer = map.getLayerData(Entity::fromRaw(entity));
    const u32 count = layer ? static_cast<u32>(layer->chunks.size()) : 0;
    if (count == 0 || capacity < count) return count;
    auto* out = boundarySpanMut<u8>(rowsPtr, static_cast<u64>(count) * 3 * sizeof(u32), "tilemap_readChunkIndex");
    if (!out) return 0;
    for (const auto& [coord, chunk] : layer->chunks) {
        std::memcpy(out, &coord.x, sizeof(i32));
        std::memcpy(out + sizeof(u32), &coord.y, sizeof(i32));
        std::memcpy(out + 2 * sizeof(u32), &chunk.revision, sizeof(u32));
        out += 3 * sizeof(u32);
    }
    return count;
}

bool readChunkTiles(tilemap::TilemapSystem& map, u32 entity, i32 chunkX, i32 chunkY, uintptr_t tilesPtr, u32 capacity) {
    constexpr u32 cells = tilemap::CHUNK_SIZE * tilemap::CHUNK_SIZE;
    if (capacity < cells) return false;
    const auto* layer = map.getLayerData(Entity::fromRaw(entity));
    if (!layer) return false;
    const auto found = layer->chunks.find({chunkX, chunkY});
    if (found == layer->chunks.end()) return false;
    auto* out = boundarySpanMut<u8>(tilesPtr, cells * sizeof(u16), "tilemap_readChunkTiles");
    if (!out) return false;
    std::memcpy(out, found->second.tiles, cells * sizeof(u16));
    return true;
}

void setRenderProps(tilemap::TilemapSystem& map, u32 entity, u32 textureHandle, u32 tilesetColumns,
                            f32 uvTileW, f32 uvTileH,
                            i32 sortLayer, f32 depth,
                            f32 parallaxX, f32 parallaxY) {
    map.setRenderProps(Entity::fromRaw(entity),
        textureHandle, tilesetColumns, uvTileW, uvTileH,
        sortLayer, depth, parallaxX, parallaxY);
}

void setTint(tilemap::TilemapSystem& map, u32 entity, f32 r, f32 g, f32 b, f32 a, f32 opacity) {
    map.setTint(Entity::fromRaw(entity), r, g, b, a, opacity);
}

void setVisible(tilemap::TilemapSystem& map, u32 entity, bool visible) {
    map.setVisible(Entity::fromRaw(entity), visible);
}

void setOriginEntity(tilemap::TilemapSystem& map, u32 layerKey, u32 originEntity) {
    map.setOriginEntity(Entity::fromRaw(layerKey),
                                    Entity::fromRaw(originEntity));
}

// --- Chunk serialization ---

// Base64 encoding uses the URL-safe alphabet (`-` / `_` instead of `+` / `/`)
// so the output embeds cleanly in JSON scene files without escaping and can
// also survive a ?query= parameter if anyone ever serves scenes over HTTP.
constexpr const char* kB64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

std::string base64Encode(const u8* data, usize len) {
    std::string out((len / 3 + (len % 3 != 0)) * 4, '=');
    char* dest = out.data();
    usize i = 0;
    for (; i + 3 <= len; i += 3, dest += 4) {
        const u32 v = (u32(data[i]) << 16) | (u32(data[i + 1]) << 8) | u32(data[i + 2]);
        dest[0] = kB64[(v >> 18) & 0x3F];
        dest[1] = kB64[(v >> 12) & 0x3F];
        dest[2] = kB64[(v >> 6) & 0x3F];
        dest[3] = kB64[v & 0x3F];
    }
    if (i < len) {
        const bool hasSecond = i + 1 < len;
        const u32 v = (u32(data[i]) << 16) | (hasSecond ? (u32(data[i + 1]) << 8) : 0);
        dest[0] = kB64[(v >> 18) & 0x3F];
        dest[1] = kB64[(v >> 12) & 0x3F];
        if (hasSecond) dest[2] = kB64[(v >> 6) & 0x3F];
    }
    return out;
}

constexpr u8 kBase64Ignored = 0xFE;
constexpr u8 kBase64Invalid = 0xFF;
constexpr auto kBase64Digits = [] {
    std::array<u8, 256> digits{};
    digits.fill(kBase64Invalid);
    for (u8 i = 0; i < 64; ++i) digits[static_cast<u8>(kB64[i])] = i;
    digits['+'] = 62;
    digits['/'] = 63;
    for (char c : {'=', '\n', '\r', ' '}) digits[static_cast<u8>(c)] = kBase64Ignored;
    return digits;
}();

bool base64Decode(std::string_view in, std::vector<u8>& out) {
    // Ignored characters can make the decoded size smaller than this bound.
    out.resize(in.size() / 4 * 3 + in.size() % 4 * 3 / 4);
    usize written = 0;
    u32 value = 0;
    u32 digitCount = 0;
    for (char c : in) {
        const u8 digit = kBase64Digits[static_cast<u8>(c)];
        if (digit == kBase64Ignored) continue;
        if (digit == kBase64Invalid) return false;
        value = (value << 6) | digit;
        if (++digitCount == 4) {
            out[written++] = static_cast<u8>(value >> 16);
            out[written++] = static_cast<u8>(value >> 8);
            out[written++] = static_cast<u8>(value);
            digitCount = 0;
            value = 0;
        }
    }
    if (digitCount >= 2) {
        const u32 tail = value << ((4 - digitCount) * 6);
        out[written++] = static_cast<u8>(tail >> 16);
        if (digitCount == 3) out[written++] = static_cast<u8>(tail >> 8);
    }
    out.resize(written);
    return true;
}

// Exports every non-empty chunk of `entity` as a single base64-encoded
// blob. Layout (all little-endian):
//   u32 magic = 'TMAP'
//   u16 chunkSize, idMask, flipH, flipV, flipD, reserved(0)
//   u32 chunkCount
//   repeated for each chunk:
//     i32 chunkX, i32 chunkY
//     u16 tiles[chunkSize * chunkSize]
// Non-empty chunks are stored in row-major coordinate order.
std::string exportChunks(tilemap::TilemapSystem& map, u32 entity) {
    auto e = Entity::fromRaw(entity);
    const auto* layer = map.getLayerData(e);
    if (!layer) return {};

    std::vector<std::pair<tilemap::ChunkCoord, const tilemap::ChunkData*>> nonEmpty;
    nonEmpty.reserve(layer->chunks.size());
    for (const auto& [coord, chunk] : layer->chunks) {
        bool anyTile = false;
        for (u32 i = 0; i < tilemap::CHUNK_SIZE * tilemap::CHUNK_SIZE; ++i) {
            if (chunk.tiles[i] != tilemap::EMPTY_TILE) { anyTile = true; break; }
        }
        if (anyTile) nonEmpty.emplace_back(coord, &chunk);
    }
    std::sort(nonEmpty.begin(), nonEmpty.end(), [](const auto& a, const auto& b) {
        return a.first.y == b.first.y ? a.first.x < b.first.x : a.first.y < b.first.y;
    });

    const u32 count = static_cast<u32>(nonEmpty.size());
    const usize perChunk = sizeof(i32) * 2
        + tilemap::CHUNK_SIZE * tilemap::CHUNK_SIZE * sizeof(u16);
    std::vector<u8> raw;
    raw.reserve(tilemap::BLOB_HEADER_V2_BYTES + count * perChunk);

    auto append = [&](const void* p, usize n) {
        const u8* b = static_cast<const u8*>(p);
        raw.insert(raw.end(), b, b + n);
    };
    tilemap::appendBlobHeader(raw, count);
    for (const auto& [coord, chunk] : nonEmpty) {
        append(&coord.x, sizeof(coord.x));
        append(&coord.y, sizeof(coord.y));
        append(chunk->tiles, sizeof(chunk->tiles));
    }

    return base64Encode(raw.data(), raw.size());
}

bool importChunks(tilemap::TilemapSystem& map, u32 entity, std::string_view encoded) {
    const auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return false;

    std::vector<u8> raw;
    if (!base64Decode(encoded, raw)) return false;
    return map.importChunkBlob(e, raw.data(), raw.size());
}

bool importChunksFromBytes(tilemap::TilemapSystem& map, u32 entity, uintptr_t encodedPtr, u32 size) {
    if (size == 0) return false;
    const auto* encoded = boundarySpan<char>(encodedPtr, size, "tilemap_importChunksFromBytes");
    return encoded && importChunks(map, entity, std::string_view(encoded, size));
}

void initInfiniteLayer(tilemap::TilemapSystem& map, u32 entity, f32 tileWidth, f32 tileHeight) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.initInfiniteLayer(e, tileWidth, tileHeight);
}

void setChunkTiles(tilemap::TilemapSystem& map, u32 entity, i32 chunkX, i32 chunkY,
                            uintptr_t tilesPtr, u32 width, u32 height) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    const auto* tiles = boundarySpan<u16>(tilesPtr, static_cast<u64>(width) * height, "tilemap_setChunkTiles");
    if (!tiles) return;
    map.setChunkTiles(e, chunkX, chunkY, tiles, width, height);
}

void removeChunk(tilemap::TilemapSystem& map, u32 entity, i32 chunkX, i32 chunkY) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    map.removeChunk(e, chunkX, chunkY);
}

void setTileAnimation(tilemap::TilemapSystem& map, u32 entity, u32 tileId,
                               uintptr_t framesPtr, u32 frameCount) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    const auto* data = boundarySpan<u32>(framesPtr, static_cast<u64>(frameCount) * 2, "tilemap_setTileAnimation");
    if (!data) return;
    std::vector<tilemap::AnimFrame> frames(frameCount);
    for (u32 i = 0; i < frameCount; i++) {
        frames[i].tile_id = static_cast<u16>(data[i * 2]);
        frames[i].duration_ms = static_cast<u16>(data[i * 2 + 1]);
    }
    map.setTileAnimation(e, static_cast<u16>(tileId),
                                     frames.data(), frameCount);
}

void clearTileAnimations(tilemap::TilemapSystem& map, u32 entity) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    map.clearTileAnimations(e);
}

void advanceAnimations(tilemap::TilemapSystem& map, u32 entity, f32 dtMs) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.advanceAnimations(e, dtMs);
}

void setTileProperty(tilemap::TilemapSystem& map, u32 entity, u32 tileId,
                              const std::string& key, const std::string& value) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return;
    map.setTileProperty(e, static_cast<u16>(tileId), key, value);
}

std::string getTileProperty(tilemap::TilemapSystem& map, u32 entity, i32 x, i32 y,
                                     const std::string& key) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY || !map.hasLayer(e)) return "";
    u16 raw = map.getTile(e, x, y);
    u16 tileId = raw & tilemap::TILE_ID_MASK;
    if (tileId == tilemap::EMPTY_TILE) return "";
    return map.getTileProperty(e, tileId, key);
}

void flipTile(tilemap::TilemapSystem& map, u32 entity, i32 x, i32 y,
                       bool flipH, bool flipV, bool flipD) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.flipTile(e, x, y, flipH, flipV, flipD);
}

void rotateTile(tilemap::TilemapSystem& map, u32 entity, i32 x, i32 y, i32 degrees) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.rotateTile(e, x, y, degrees);
}

void setGridType(tilemap::TilemapSystem& map, u32 entity, u32 type) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.setGridType(e, static_cast<tilemap::GridType>(type));
}

void setHexParams(tilemap::TilemapSystem& map, u32 entity, f32 sideLength, u32 staggerAxisX, u32 staggerIndexEven) {
    auto e = Entity::fromRaw(entity);
    if (e == INVALID_ENTITY) return;
    map.setHexParams(e, sideLength, staggerAxisX != 0, staggerIndexEven != 0);
}

static f32 s_coordBuffer[2] = {};

uintptr_t tileToWorld(tilemap::TilemapSystem& map, u32 entity, i32 tx, i32 ty,
                               f32 originX, f32 originY) {
    auto e = Entity::fromRaw(entity);
    map.tileToWorld(e, tx, ty, originX, originY,
                                s_coordBuffer[0], s_coordBuffer[1]);
    return reinterpret_cast<uintptr_t>(s_coordBuffer);
}

uintptr_t worldToTile(tilemap::TilemapSystem& map, u32 entity, f32 wx, f32 wy,
                               f32 originX, f32 originY) {
    auto e = Entity::fromRaw(entity);
    i32 tx, ty;
    map.worldToTile(e, wx, wy, originX, originY, tx, ty);
    s_coordBuffer[0] = static_cast<f32>(tx);
    s_coordBuffer[1] = static_cast<f32>(ty);
    return reinterpret_cast<uintptr_t>(s_coordBuffer);
}

}  // namespace

// Both entry points run on the render owner and call the same operation.
#define ES_TILEMAP_EXPAND(...) __VA_ARGS__
#define ES_TILEMAP_CALL(Result, Name, Params, Args) \
    Result tilemap_##Name Params { \
        return Name(*activeCtx().require<tilemap::TilemapWorlds>().legacy(), ES_TILEMAP_EXPAND Args); \
    } \
    Result tilemap_##Name##InWorld(ecs::Registry& registry, ES_TILEMAP_EXPAND Params) { \
        return Name(*activeCtx().require<tilemap::TilemapWorlds>().select(registry), ES_TILEMAP_EXPAND Args); \
    }

ES_TILEMAP_CALL(void, initLayer, (u32 entity, u32 width, u32 height, f32 tileWidth, f32 tileHeight),
                (entity, width, height, tileWidth, tileHeight))
ES_TILEMAP_CALL(void, initInfinite, (u32 entity, f32 tileWidth, f32 tileHeight),
                (entity, tileWidth, tileHeight))
ES_TILEMAP_CALL(void, initInfiniteLayer, (u32 entity, f32 tileWidth, f32 tileHeight),
                (entity, tileWidth, tileHeight))
ES_TILEMAP_CALL(void, destroyLayer, (u32 entity),
                (entity))
ES_TILEMAP_CALL(bool, hasLayer, (u32 entity),
                (entity))
ES_TILEMAP_CALL(u32, getEditRevision, (u32 entity),
                (entity))
ES_TILEMAP_CALL(u32, getGeneration, (u32 entity),
                (entity))
ES_TILEMAP_CALL(u32, readChunkIndex, (u32 entity, uintptr_t rowsPtr, u32 capacity),
                (entity, rowsPtr, capacity))
ES_TILEMAP_CALL(bool, readChunkTiles, (u32 entity, i32 chunkX, i32 chunkY, uintptr_t tilesPtr, u32 capacity),
                (entity, chunkX, chunkY, tilesPtr, capacity))
ES_TILEMAP_CALL(void, setTile, (u32 entity, i32 x, i32 y, u32 tileId),
                (entity, x, y, tileId))
ES_TILEMAP_CALL(u32, getTile, (u32 entity, i32 x, i32 y),
                (entity, x, y))
ES_TILEMAP_CALL(void, fillRect, (u32 entity, i32 x, i32 y, u32 w, u32 h, u32 tileId),
                (entity, x, y, w, h, tileId))
ES_TILEMAP_CALL(void, setTiles, (u32 entity, uintptr_t tilesPtr, u32 count),
                (entity, tilesPtr, count))
ES_TILEMAP_CALL(void, setChunkTiles, (u32 entity, i32 chunkX, i32 chunkY, uintptr_t tilesPtr, u32 width, u32 height),
                (entity, chunkX, chunkY, tilesPtr, width, height))
ES_TILEMAP_CALL(void, removeChunk, (u32 entity, i32 chunkX, i32 chunkY),
                (entity, chunkX, chunkY))
ES_TILEMAP_CALL(void, flipTile, (u32 entity, i32 x, i32 y, bool flipH, bool flipV, bool flipD),
                (entity, x, y, flipH, flipV, flipD))
ES_TILEMAP_CALL(void, rotateTile, (u32 entity, i32 x, i32 y, i32 degrees),
                (entity, x, y, degrees))
ES_TILEMAP_CALL(void, setTilesets, (u32 entity, uintptr_t dataPtr, u32 count),
                (entity, dataPtr, count))
ES_TILEMAP_CALL(void, setRenderProps, (u32 entity, u32 textureHandle, u32 tilesetColumns, f32 uvTileW, f32 uvTileH, i32 sortLayer, f32 depth, f32 parallaxX, f32 parallaxY),
                (entity, textureHandle, tilesetColumns, uvTileW, uvTileH, sortLayer, depth, parallaxX, parallaxY))
ES_TILEMAP_CALL(void, setTint, (u32 entity, f32 r, f32 g, f32 b, f32 a, f32 opacity),
                (entity, r, g, b, a, opacity))
ES_TILEMAP_CALL(void, setVisible, (u32 entity, bool visible),
                (entity, visible))
ES_TILEMAP_CALL(void, setOriginEntity, (u32 layerKey, u32 originEntity),
                (layerKey, originEntity))
ES_TILEMAP_CALL(void, setGridType, (u32 entity, u32 type),
                (entity, type))
ES_TILEMAP_CALL(void, setHexParams, (u32 entity, f32 sideLength, u32 staggerAxisX, u32 staggerIndexEven),
                (entity, sideLength, staggerAxisX, staggerIndexEven))
ES_TILEMAP_CALL(uintptr_t, tileToWorld, (u32 entity, i32 tx, i32 ty, f32 originX, f32 originY),
                (entity, tx, ty, originX, originY))
ES_TILEMAP_CALL(uintptr_t, worldToTile, (u32 entity, f32 wx, f32 wy, f32 originX, f32 originY),
                (entity, wx, wy, originX, originY))
ES_TILEMAP_CALL(void, setTileAnimation, (u32 entity, u32 tileId, uintptr_t framesPtr, u32 frameCount),
                (entity, tileId, framesPtr, frameCount))
ES_TILEMAP_CALL(void, clearTileAnimations, (u32 entity),
                (entity))
ES_TILEMAP_CALL(void, advanceAnimations, (u32 entity, f32 dtMs),
                (entity, dtMs))
ES_TILEMAP_CALL(void, setTileProperty, (u32 entity, u32 tileId, const std::string& key, const std::string& value),
                (entity, tileId, key, value))
ES_TILEMAP_CALL(std::string, getTileProperty, (u32 entity, i32 x, i32 y, const std::string& key),
                (entity, x, y, key))
ES_TILEMAP_CALL(std::string, exportChunks, (u32 entity),
                (entity))
ES_TILEMAP_CALL(bool, importChunks, (u32 entity, const std::string& encoded),
                (entity, encoded))
ES_TILEMAP_CALL(bool, importChunksFromBytes, (u32 entity, uintptr_t encodedPtr, u32 size),
                (entity, encodedPtr, size))

#undef ES_TILEMAP_CALL
#undef ES_TILEMAP_EXPAND

}  // namespace esengine

#endif  // ES_ENABLE_TILEMAP
