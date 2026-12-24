// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    TexelTables.hpp
 * @brief   The GPU's copies of the tables worlds keep (TexelMirror), brought up to date when a view first draws from one.
 */
#pragma once

#include "../../core/Derived.hpp"
#include "../../core/TexelMirror.hpp"
#include "../../core/Types.hpp"
#include "./GfxDevice.hpp"

#include <memory>
#include <vector>

namespace esengine {

class TexelTables {
public:
    explicit TexelTables(GfxDevice& device) : device_(device) {}
    TexelTables(const TexelTables&) = delete;
    TexelTables& operator=(const TexelTables&) = delete;

    /** Lets go of the copies whose table is gone. */
    void beginFrame();
    void shutdown();

    /** @p table's texture with everything written to it so far; 0 while there is nothing in it or no device to hold it. */
    u32 texture(const std::shared_ptr<TexelMirror>& table);

private:
    struct Copy {
        std::weak_ptr<TexelMirror> of;
        const TexelMirror* key = nullptr;
        TextureHandle texture = TextureHandle::Invalid;
        u32 rows = 0;
        Stamp on;
    };
    GfxDevice& device_;
    std::vector<Copy> copies_;
};

}  // namespace esengine
