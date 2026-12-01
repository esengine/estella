// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    GlesBackend.cpp
 * @brief   The OpenGL ES 3 backend: the engine's GLDevice (the WebGL2 backend) on the platform's own driver, through EGL.
 * @details For the devices where Dawn's Vulkan path costs the frame more than it gives: an Adreno 5xx on Android 10
 *          builds its Vulkan commands on the calling thread, beside Dawn and the game, and a light 2D game misses 60 fps
 *          there that the same device holds through GLES (issue #247). Chrome draws WebGPU through GLES on those devices
 *          for the same reason.
 *
 *          One EGL context lives as long as the host: the engine's textures, buffers and programs are its objects, and a
 *          window going away (screen off, the app backgrounded) must not take them along. Each window gets a surface of
 *          its own, made current with the context; between windows the context stays current with no surface at all, or
 *          a one-pixel pbuffer where the driver cannot do without one.
 */
#include "RenderBackend.hpp"

#include "../Bench.hpp"
#include "../BootLog.hpp"
#include "../PackagedConfig.hpp"
#include "../Runtime.hpp"

#include "esengine/renderer/rhi/GLDevice.hpp"
#include "esengine/renderer/rhi/OpenGLHeaders.hpp"

#include <EGL/egl.h>
#include <EGL/eglext.h>
#if defined(__ANDROID__)
#include <android/native_window.h>
#endif

#include <string>

using namespace esengine;

namespace eshost {
namespace {

std::string glString(GLenum name) {
    const auto* text = reinterpret_cast<const char*>(glGetString(name));
    return text ? std::string(text) : std::string();
}

class GlesBackend final : public RenderBackend {
public:
    ~GlesBackend() override {
        if (display_ == EGL_NO_DISPLAY) return;
        eglMakeCurrent(display_, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT);
        if (window_surface_ != EGL_NO_SURFACE) eglDestroySurface(display_, window_surface_);
        if (idle_surface_ != EGL_NO_SURFACE) eglDestroySurface(display_, idle_surface_);
        if (context_ != EGL_NO_CONTEXT) eglDestroyContext(display_, context_);
        eglTerminate(display_);
    }

    GraphicsApi api() const override { return GraphicsApi::GLES; }

    // A GL context is current on ONE thread, and this one is made current on the frame thread at boot.
    bool supportsRenderThread() const override { return false; }

    bool create(Platform&, std::string_view packagedConfig) override {
        display_ = eglGetDisplay(EGL_DEFAULT_DISPLAY);
        if (display_ == EGL_NO_DISPLAY || !eglInitialize(display_, nullptr, nullptr)) {
            ESHOST_LOGE("gles: no EGL display (0x%x)", eglGetError());
            display_ = EGL_NO_DISPLAY;
            return false;
        }
        // The engine's own MSAA (msaaSamples, 4 unless the project says otherwise) covers what it draws off-screen; what
        // it draws straight to the window is antialiased by the window's samples, as a browser's `antialias` context
        // and Dawn's surface samples do it. A config without them is taken where the driver has none.
        const int wanted = packagedConfigInt(packagedConfig, "\"msaaSamples\"", 4);
        if (!chooseConfig(wanted > 1 ? 4 : 0) && !chooseConfig(0)) {
            ESHOST_LOGE("gles: no OpenGL ES 3 window config (0x%x)", eglGetError());
            return false;
        }
        const EGLint contextAttribs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
        context_ = eglCreateContext(display_, config_, EGL_NO_CONTEXT, contextAttribs);
        if (context_ == EGL_NO_CONTEXT) {
            ESHOST_LOGE("gles: eglCreateContext failed (0x%x)", eglGetError());
            return false;
        }
        if (!makeIdleCurrent()) return false;

        version_ = glString(GL_VERSION);
        renderer_ = glString(GL_RENDERER);
        bootNote("gpu: %s %s — %s (EGL %d samples)", glString(GL_VENDOR).c_str(), renderer_.c_str(), version_.c_str(), samples_);
        // A software rasterizer is a CPU, and the bench's ceiling on a frame's drawing is a different number there.
        const bool software = renderer_.find("SwiftShader") != std::string::npos
            || renderer_.find("llvmpipe") != std::string::npos;
        benchNoteAdapter(software ? "cpu" : "integrated");

        owned_ = makeUnique<GLDevice>();
        gfx_ = owned_.get();
        gfx_->setPresenter([this] { return swap(); });
        return true;
    }

    std::unique_ptr<GfxDevice> takeDevice() override { return std::move(owned_); }
    GfxDevice& device() override { return *gfx_; }

    bool bindSurface(const WebGPUDevice::NativeSurface& window, u32, u32, SurfaceOptions options) override {
        if (window.handle != window_ || window_surface_ == EGL_NO_SURFACE) {
            releaseSurface();
            auto* native = static_cast<EGLNativeWindowType>(window.handle);
#if defined(__ANDROID__)
            // The window's buffers in the config's own pixel format, as EGL on Android asks before a surface is made.
            EGLint format = 0;
            eglGetConfigAttrib(display_, config_, EGL_NATIVE_VISUAL_ID, &format);
            ANativeWindow_setBuffersGeometry(native, 0, 0, format);
#endif
            window_surface_ = eglCreateWindowSurface(display_, config_, native, nullptr);
            if (window_surface_ == EGL_NO_SURFACE) {
                ESHOST_LOGE("gles: eglCreateWindowSurface failed (0x%x)", eglGetError());
                return false;
            }
            window_ = window.handle;
        }
        // An EGL window surface follows its window's size by itself: there is no swapchain to configure, and the
        // engine's viewport is what the new size reaches.
        if (!eglMakeCurrent(display_, window_surface_, window_surface_, context_)) {
            ESHOST_LOGE("gles: eglMakeCurrent on the window failed (0x%x)", eglGetError());
            return false;
        }
        // The display's own rate, which is what paces the frame loop between swaps; a bench runs as fast as it can.
        eglSwapInterval(display_, options.uncapped ? 0 : 1);
        lost_reported_ = false;
        return true;
    }

    void releaseSurface() override {
        if (window_surface_ == EGL_NO_SURFACE) return;
        // Off the window first: a surface that is current is not destroyed until it stops being so.
        makeIdleCurrent();
        eglDestroySurface(display_, window_surface_);
        window_surface_ = EGL_NO_SURFACE;
        window_ = nullptr;
    }

    std::string describe() const override { return "OpenGL ES / " + version_ + " / " + renderer_; }

private:
    bool chooseConfig(EGLint samples) {
        const EGLint attribs[] = {
            EGL_RENDERABLE_TYPE, EGL_OPENGL_ES3_BIT_KHR,
            EGL_SURFACE_TYPE, EGL_WINDOW_BIT | EGL_PBUFFER_BIT,
            EGL_RED_SIZE, 8, EGL_GREEN_SIZE, 8, EGL_BLUE_SIZE, 8, EGL_ALPHA_SIZE, 0,
            // What a WebGL context is given (packagedRuntime's glContextAttributes): sprite masks draw through stencil.
            EGL_DEPTH_SIZE, 24, EGL_STENCIL_SIZE, 8,
            EGL_SAMPLE_BUFFERS, samples > 0 ? 1 : 0, EGL_SAMPLES, samples,
            EGL_NONE,
        };
        EGLint count = 0;
        if (!eglChooseConfig(display_, attribs, &config_, 1, &count) || count < 1) return false;
        samples_ = samples;
        return true;
    }

    /** Current with no window: surfaceless where the driver allows it, else a one-pixel pbuffer. */
    bool makeIdleCurrent() {
        if (eglMakeCurrent(display_, EGL_NO_SURFACE, EGL_NO_SURFACE, context_)) return true;
        if (idle_surface_ == EGL_NO_SURFACE) {
            const EGLint attribs[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
            idle_surface_ = eglCreatePbufferSurface(display_, config_, attribs);
        }
        if (idle_surface_ != EGL_NO_SURFACE && eglMakeCurrent(display_, idle_surface_, idle_surface_, context_)) return true;
        ESHOST_LOGE("gles: the context cannot be made current without a window (0x%x)", eglGetError());
        return false;
    }

    /** GLDevice's presenter: false only when the context is gone, which loses the device; other refusals are a window
     *  going away under the frame, which the next bindSurface answers. */
    bool swap() {
        if (window_surface_ == EGL_NO_SURFACE) return true;
        if (eglSwapBuffers(display_, window_surface_)) return true;
        const EGLint error = eglGetError();
        if (error == EGL_CONTEXT_LOST) return false;
        if (!lost_reported_) {
            lost_reported_ = true;
            ESHOST_LOGE("gles: eglSwapBuffers refused the frame (0x%x)", error);
        }
        return true;
    }

    EGLDisplay display_ = EGL_NO_DISPLAY;
    EGLConfig config_ = nullptr;
    EGLContext context_ = EGL_NO_CONTEXT;
    EGLSurface window_surface_ = EGL_NO_SURFACE;
    EGLSurface idle_surface_ = EGL_NO_SURFACE;
    void* window_ = nullptr;
    EGLint samples_ = 0;
    bool lost_reported_ = false;
    std::string version_;
    std::string renderer_;
    std::unique_ptr<GLDevice> owned_;
    GLDevice* gfx_ = nullptr;
};

}  // namespace

std::unique_ptr<RenderBackend> makeGlesBackend() { return std::make_unique<GlesBackend>(); }

}  // namespace eshost
