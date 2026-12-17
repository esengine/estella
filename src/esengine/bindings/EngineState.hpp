// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include <glm/glm.hpp>
#include "../core/Types.hpp"

namespace esengine {

struct EngineState {
    int webgl_context = 0;
    bool owns_webgl_context = false;
    bool initialized = false;
    bool immediate_draw_active = false;
    // Off by default: glGetError is a synchronous GPU-process round-trip paid every
    // frame, which starves the event loop under a busy GPU. GLDebug.enable() opts in;
    // gl_checkErrors() always checks.
    bool gl_error_check_enabled = false;
    u32 viewport_width = 1280;
    u32 viewport_height = 720;
    glm::vec4 clear_color{0.0f, 0.0f, 0.0f, 1.0f};
    glm::mat4 current_view_projection{1.0f};
};

}  // namespace esengine
