// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    OpenGLHeaders.hpp
 * @brief   Platform OpenGL header includes.
 */
#pragma once

// =============================================================================
// OpenGL Headers
// =============================================================================

// WebGL 2 and Android (ES_NATIVE_GLES) use GLES 3 headers; other native builds get only constant fallbacks.
#if defined(__EMSCRIPTEN__)
#include <GLES3/gl3.h>
#elif defined(ES_NATIVE_GLES)
#include <GLES3/gl3.h>
#include <GLES2/gl2ext.h>
#endif

// GL blend equation constants not guaranteed across all GLES3/WebGL2 headers
#ifndef GL_FUNC_ADD
    #define GL_FUNC_ADD 0x8006
#endif
#ifndef GL_MIN
    #define GL_MIN 0x8007
#endif
#ifndef GL_MAX
    #define GL_MAX 0x8008
#endif
#ifndef GL_BLEND_EQUATION
    #define GL_BLEND_EQUATION 0x8009
#endif

// GL constants not guaranteed across all GLES3/WebGL2 headers
#ifndef GL_CONTEXT_LOST
    #define GL_CONTEXT_LOST 0x0507
#endif
#ifndef GL_CONTEXT_LOST_WEBGL
    #define GL_CONTEXT_LOST_WEBGL 0x9242
#endif
#ifndef GL_INCR
    #define GL_INCR      0x1E02
#endif
#ifndef GL_DECR
    #define GL_DECR      0x1E03
#endif
#ifndef GL_INVERT
    #define GL_INVERT    0x150A
#endif
#ifndef GL_INCR_WRAP
    #define GL_INCR_WRAP 0x8507
#endif
#ifndef GL_DECR_WRAP
    #define GL_DECR_WRAP 0x8508
#endif
