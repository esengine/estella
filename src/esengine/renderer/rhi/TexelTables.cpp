// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./TexelTables.hpp"

#include "../../core/FrameProfiler.hpp"

namespace esengine {

namespace {

/// Fetched by index, as the instance records are: never filtered, no levels.
TextureDesc tableTexture(u32 rows) {
    TextureDesc desc;
    desc.width = TexelMirror::WIDTH;
    desc.height = rows;
    desc.format = GfxPixelFormat::RGBA32F;
    desc.minFilter = TextureFilter::Nearest;
    desc.magFilter = TextureFilter::Nearest;
    desc.wrapS = TextureWrap::ClampToEdge;
    desc.wrapT = TextureWrap::ClampToEdge;
    desc.mipmaps = false;
    return desc;
}

}  // namespace

void TexelTables::beginFrame() {
    ES_PROFILE_COUNTER("render.tables.rows", 0);
    std::erase_if(copies_, [this](const Copy& copy) {
        if (!copy.of.expired()) return false;
        if (copy.texture != TextureHandle::Invalid) device_.deleteTexture(copy.texture);
        return true;
    });
}

void TexelTables::shutdown() {
    for (const Copy& copy : copies_) {
        if (copy.texture != TextureHandle::Invalid) device_.deleteTexture(copy.texture);
    }
    copies_.clear();
}

u32 TexelTables::texture(const std::shared_ptr<TexelMirror>& table) {
    if (!table || table->rows() == 0) return 0;
    Copy* copy = nullptr;
    for (Copy& known : copies_) {
        // A new table may lie where one that is gone did.
        if (known.key == table.get() && !known.of.expired()) { copy = &known; break; }
    }
    if (!copy) copy = &copies_.emplace_back(Copy{table, table.get(), TextureHandle::Invalid, 0, {}});
    if (!device_.isDeviceUsable()) return static_cast<u32>(copy->texture);
    u32 sent = 0;
    if (copy->rows != table->rows()) {
        // A larger table is another texture. Nothing drawn this frame holds the old one: worlds write their tables before it.
        if (copy->texture != TextureHandle::Invalid) device_.deleteTexture(copy->texture);
        copy->texture = device_.createTexture(tableTexture(table->rows()), GfxContent::transient(), table->data());
        copy->rows = copy->texture == TextureHandle::Invalid ? 0 : table->rows();
        if (copy->rows == 0) return 0;
        copy->on.takeSource(device_.deviceSource());
        table->forget();
        sent = copy->rows;
    } else if (!copy->on.current()) {
        device_.updateTexture(copy->texture, 0, 0, TexelMirror::WIDTH, copy->rows, table->data(), false);
        copy->on.takeSource(device_.deviceSource());
        table->forget();
        sent = copy->rows;
    } else {
        table->drain([&](u32 row, u32 rows, u32 from, u32 to) {
            device_.updateTexture(copy->texture, static_cast<i32>(from), static_cast<i32>(row), to - from, rows,
                                  table->data() + static_cast<usize>(row) * TexelMirror::WIDTH + from, false);
            sent += rows;
        });
    }
    if (sent != 0) ES_PROFILE_COUNTER("render.tables.rows", sent);
    return static_cast<u32>(copy->texture);
}

}  // namespace esengine
