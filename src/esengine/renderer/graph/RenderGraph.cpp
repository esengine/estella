// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    RenderGraph.cpp
 * @brief   Compile and run a frame's full-screen passes. See RenderGraph.hpp.
 */
#include "RenderGraph.hpp"

#include "../../core/Log.hpp"
#include "../rhi/GfxDevice.hpp"

#include <algorithm>

namespace esengine {

void GpuTimer::observeDevice(GfxDevice& device) {
    if (generation_ == device.deviceGeneration()) return;
    generation_ = device.deviceGeneration();
    for (bool& pending : inflight_) pending = false;
    read_ = write_ = 0;
    state_ = 0;
    active_ = false;
    last_ms_ = -1.0f;
}

void GpuTimer::suspend() {
    // WebGPU's whole-span replies arrive in a queue; drain the old spans when this mode returns.
    for (bool& publish : publish_) publish = false;
    last_ms_ = -1.0f;
}

void GpuTimer::begin(GfxDevice& device) {
    observeDevice(device);
    if (!device.isDeviceUsable()) return;
    if (state_ == 0) {
        state_ = 1;
        for (u32& query : queries_) {
            if (query == 0) query = device.createTimerQuery();
            if (!device.isTimerQueryRealized(query)) {
                state_ = 2;
                break;
            }
        }
    }
    if (state_ != 1 || inflight_[write_]) return;
    device.beginTimerQuery(queries_[write_]);
    active_ = true;
}

void GpuTimer::end(GfxDevice& device) {
    if (!active_) return;
    active_ = false;
    if (!device.isDeviceUsable() || generation_ != device.deviceGeneration()) return;
    device.endTimerQuery();
    inflight_[write_] = true;
    publish_[write_] = true;
    write_ = (write_ + 1) % kRing;
}

void GpuTimer::poll(GfxDevice& device) {
    observeDevice(device);
    if (!device.isDeviceUsable()) {
        suspend();
        return;
    }
    if (state_ != 1) return;
    if (device.timerDisjoint()) {
        for (bool& pending : inflight_) pending = false;
        read_ = write_;
        last_ms_ = -1.0f;
        return;
    }
    while (inflight_[read_]) {
        u64 ns = 0;
        if (!device.getTimerQueryNs(queries_[read_], &ns)) break;
        if (publish_[read_]) last_ms_ = static_cast<f32>(ns) / 1.0e6f;
        inflight_[read_] = false;
        read_ = (read_ + 1) % kRing;
    }
}

} // namespace esengine

namespace esengine::rg {

RenderGraph::RenderGraph(GfxDevice& device, TargetPool& pool)
    : device_(device), pool_(pool) {}

RenderGraph::RenderGraph(GfxDevice& device)
    : device_(device), ownedPool_(makeUnique<TargetPool>(device)), pool_(*ownedPool_) {}

RenderGraph::~RenderGraph() = default;

// =============================================================================
// PassTimer
// =============================================================================

bool PassTimer::available() {
    if (!device_.isDeviceUsable()) {
        suspend();
        open_ = false;
        return false;
    }
    if (generation_ != device_.deviceGeneration()) {
        // The old backend's readbacks are gone. Keep the IDs the registry just tried to rebuild.
        suspend();
        generation_ = device_.deviceGeneration();
        open_ = false;
        state_ = 0;
    }
    if (state_ == 0) {
        if (queries_.empty()) {
            const u32 probe = device_.createTimerQuery();
            if (probe != 0) queries_.push_back(probe);  // kept: it is the first slot's query
        }
        const bool realized = !queries_.empty() && std::all_of(queries_.begin(), queries_.end(), [this](u32 query) {
            return query == 0 || device_.isTimerQueryRealized(query);
        });
        state_ = realized ? 1 : 2;
        arming_ = device_.timesPassesByArming();
    }
    return state_ == 1;
}

u32 PassTimer::queryFor(u32 frame, u32 index) {
    const usize at = static_cast<usize>(frame) * kMaxPasses + index;
    if (queries_.size() <= at) queries_.resize(at + 1, 0);
    if (queries_[at] == 0) queries_[at] = device_.createTimerQuery();
    return queries_[at];
}

u32 PassTimer::nextScopeQuery() {
    Frame& frame = frames_[cur_];
    const u32 index = static_cast<u32>(frame.slots.size());
    const u32 query = index < kMaxPasses ? queryFor(cur_, index) : 0;
    if (query == 0) {
        // Without every pass and segment, the frame cannot supply a valid graph total.
        discard(frame);
        ++framesDropped_;
        timing_ = false;
    }
    return query;
}

GfxReadbackStatus PassTimer::poll(Frame& frame) {
    auto status = GfxReadbackStatus::Ready;
    for (Slot& slot : frame.slots) {
        if (slot.done) continue;
        u64 ns = 0;
        const auto sample = device_.pollPassTimer(slot.query, &ns);
        if (sample == GfxReadbackStatus::Pending) {
            status = GfxReadbackStatus::Pending;
            continue;
        }
        slot.done = true;
        if (sample == GfxReadbackStatus::Failed) return sample;
        slot.ms = static_cast<f32>(ns) / 1.0e6f;
    }
    return status;
}

void PassTimer::discard(Frame& frame) {
    for (const Slot& slot : frame.slots) {
        if (!slot.done) device_.discardPassTimer(slot.query);
    }
    frame.inflight = false;
}

void PassTimer::suspend() {
    const bool live = generation_ == device_.deviceGeneration() && device_.isDeviceUsable();
    for (Frame& f : frames_) {
        if (live && f.inflight) discard(f);
        else f.inflight = false;
    }
    last_.clear();
    lastTotal_ = -1.0f;
    timing_ = false;
}

void PassTimer::beginFrame() {
    if (!available()) return;
    if (device_.timerDisjoint()) {
        // Timing was disturbed: what is in flight is meaningless.
        ++framesDisjoint_;
        suspend();
    }
    for (u32 i = 0; i < kFrames; ++i) {
        Frame& f = frames_[i];
        if (!f.inflight) continue;
        const auto status = poll(f);
        if (status == GfxReadbackStatus::Pending) continue;
        if (status == GfxReadbackStatus::Failed) {
            discard(f);
            ++framesDropped_;
            continue;
        }
        f.inflight = false;
        ++framesRead_;
        if (frameNo_[i] <= lastNo_) continue;  // an older frame finishing after a newer one: skip
        lastNo_ = frameNo_[i];
        last_.clear();
        lastTotal_ = 0.0f;
        for (const Slot& slot : f.slots) {
            lastTotal_ += slot.ms;
            bool merged = false;
            for (Entry& e : last_) {
                if (e.name == slot.name) { e.ms += slot.ms; merged = true; break; }
            }
            if (!merged) last_.push_back({slot.name, slot.ms});
        }
    }
    ++counter_;
    // Every slot still waiting on the device: this frame is not timed, and the device answers for the ones it has. Overwriting
    // the oldest instead, a renderer that hands the device frames faster than it finishes them (a GPU-bound game, a page with no
    // frame cap) dropped every frame before its answer came, and read the first frame's times for as long as it ran. A slot the
    // device has not answered in a long while is given up on, so a lost query does not stop the timer.
    const u32 next = (cur_ + 1) % kFrames;
    if (frames_[next].inflight && counter_ - frameNo_[next] < kGiveUpFrames) {
        timing_ = false;
        ++framesSkipped_;
        return;
    }
    if (frames_[next].inflight) {
        discard(frames_[next]);
        ++framesDropped_;
    }
    cur_ = next;
    frames_[cur_].slots.clear();
    frames_[cur_].inflight = false;
    frameNo_[cur_] = counter_;
    timing_ = true;
}

void PassTimer::endFrame() {
    if (state_ != 1 || !timing_) return;
    end();
    frames_[cur_].inflight = !frames_[cur_].slots.empty();
}

void PassTimer::segment(const std::string& name) {
    if (state_ != 1 || !timing_ || arming_ || !open_) return;
    end();
    const u32 query = nextScopeQuery();
    if (query == 0) return;
    Slot slot;
    slot.name = names_.insert(pass_ + "/" + name).first->c_str();
    slot.query = query;
    frames_[cur_].slots.push_back(slot);
    device_.beginTimerQuery(query);
    open_ = true;
}

void PassTimer::begin(const std::string& name) {
    if (state_ != 1 || !timing_) return;
    end();
    pass_ = name;
    const u32 query = nextScopeQuery();
    if (query == 0) return;
    Slot slot;
    slot.name = names_.insert(name).first->c_str();
    slot.query = query;
    frames_[cur_].slots.push_back(slot);
    if (arming_) device_.armPassTimer(query);
    else device_.beginTimerQuery(query);
    open_ = true;
}

void PassTimer::end() {
    if (!open_) return;
    open_ = false;
    if (arming_) device_.armPassTimer(0);
    else device_.endTimerQuery();
}


void RenderGraph::begin(u32 refWidth, u32 refHeight) {
    // Kept, not freed: the vectors' capacity is the whole point of reusing one
    // graph across frames.
    resources_.clear();
    passes_.clear();
    inputScratch_.clear();
    finalTarget_ = kNoResource;

    // Only what THIS graph borrowed goes back: the pool is shared with the
    // frame's other chains and with whatever holds a target across them.
    for (const TargetHandle handle : borrowed_) pool_.release(handle);
    borrowed_.clear();
    // The pool's OWNER ticks its clock. A borrowed one is ticked once per frame
    // by the frame; ticking it per chain would age a target faster on a scene
    // that happens to have more cameras.
    if (ownedPool_) pool_.age();

    refWidth_ = refWidth;
    refHeight_ = refHeight;
    executed_ = 0;
}

ResourceId RenderGraph::importTexture(TextureHandle texture, u32 width, u32 height) {
    Resource res;
    res.kind = Kind::ImportedTexture;
    res.texture = texture;
    res.width = width;
    res.height = height;
    resources_.push_back(res);
    return static_cast<ResourceId>(resources_.size() - 1);
}

ResourceId RenderGraph::importTarget(FramebufferHandle target, u32 width, u32 height, bool output,
                                     TextureHandle readable) {
    Resource res;
    res.kind = Kind::ImportedTarget;
    res.target = target;
    res.texture = readable;
    res.width = width;
    res.height = height;
    resources_.push_back(res);
    const ResourceId id = static_cast<ResourceId>(resources_.size() - 1);
    if (output) finalTarget_ = id;
    return id;
}

ResourceId RenderGraph::createTarget(const TargetDesc& desc) {
    Resource res;
    res.kind = Kind::Transient;
    res.desc = desc;
    resolveSize(res);
    resources_.push_back(res);
    return static_cast<ResourceId>(resources_.size() - 1);
}

ResourceId RenderGraph::createExternalTarget(const TargetDesc& desc) {
    const ResourceId id = createTarget(desc);
    Resource& res = resources_[id];
    res.pooled = acquire(res);
    if (res.pooled == kNoTarget) return kNoResource;
    res.texture = pool_.textureOf(res.pooled);
    return id;
}

FramebufferHandle RenderGraph::framebufferOf(ResourceId id) const {
    if (id >= resources_.size()) return FramebufferHandle::Default;
    const Resource& res = resources_[id];
    if (res.kind == Kind::ImportedTarget) return res.target;
    if (res.pooled == kNoTarget) return FramebufferHandle::Default;
    return pool_.framebufferOf(res.pooled);
}

std::pair<u32, u32> RenderGraph::extentOf(ResourceId id) const {
    if (id >= resources_.size()) return {};
    return {resources_[id].width, resources_[id].height};
}

void RenderGraph::addPass(PassDesc pass) {
    if (pass.copyColorSamplesFrom != kNoResource) pass.dependencies.push_back(pass.copyColorSamplesFrom);
    passes_.push_back(std::move(pass));
}

void RenderGraph::resolveSize(Resource& res) const {
    // An absolute size is the target saying its texels are its own — a shadow
    // atlas divides into tiles of a fixed size, so a fraction of the window
    // would change how many maps fit when the window changed.
    if (res.desc.width > 0 && res.desc.height > 0) {
        res.width = res.desc.width;
        res.height = res.desc.height;
        return;
    }
    const f32 scale = res.desc.scale > 0.0f ? res.desc.scale : 1.0f;
    res.width = std::max(1u, static_cast<u32>(static_cast<f32>(refWidth_) * scale));
    res.height = std::max(1u, static_cast<u32>(static_cast<f32>(refHeight_) * scale));
}

void RenderGraph::cull() {
    std::vector<bool>& live = live_;
    live.assign(passes_.size(), false);
    if (finalTarget_ == kNoResource) return;

    // Walk back from the final target: a resource is wanted if the image needs
    // it, and a pass is live if it writes one. Reverse order because a pass can
    // only be fed by a pass before it — the graph is built in submission order.
    std::vector<bool>& wanted = wanted_;
    wanted.assign(resources_.size(), false);
    wanted[finalTarget_] = true;
    for (i32 i = static_cast<i32>(passes_.size()) - 1; i >= 0; --i) {
        const PassDesc& pass = passes_[static_cast<usize>(i)];
        if (!pass.keep && (pass.write >= resources_.size() || !wanted[pass.write])) continue;
        live[static_cast<usize>(i)] = true;
        for (ResourceId read : pass.reads) {
            if (read < resources_.size()) wanted[read] = true;
        }
        // A dependency is wanted on the same terms as a read: the pass that
        // produces it contributed to the image even though nothing binds it.
        for (ResourceId dep : pass.dependencies) {
            if (dep < resources_.size()) wanted[dep] = true;
        }
    }
}

TargetHandle RenderGraph::acquire(const Resource& res) {
    TargetShape shape;
    shape.width = res.width;
    shape.height = res.height;
    shape.format = res.desc.format;
    shape.linearFilter = res.desc.linearFilter;
    shape.depthStencil = res.desc.depthStencil;
    shape.samples = res.desc.samples;
    shape.gbuffer = res.desc.gbuffer;
    shape.storage = res.desc.storage;
    const TargetHandle handle = pool_.acquire(shape);
    if (handle != kNoTarget) borrowed_.push_back(handle);
    return handle;
}

void RenderGraph::release(Resource& res) {
    if (res.pooled == kNoTarget) return;
    pool_.release(res.pooled);
    res.pooled = kNoTarget;
    res.texture = TextureHandle::Invalid;
}

void RenderGraph::execute() {
    cull();
    const std::vector<bool>& live = live_;

    // Last read decides when a target goes back to the pool. A transient nobody
    // reads is still written, so its life ends at the pass that wrote it.
    for (auto& res : resources_) res.lastRead = -1;
    for (usize i = 0; i < passes_.size(); ++i) {
        if (!live[i]) continue;
        for (ResourceId read : passes_[i].reads) {
            if (read < resources_.size()) resources_[read].lastRead = static_cast<i32>(i);
        }
        for (ResourceId dep : passes_[i].dependencies) {
            if (dep < resources_.size()) resources_[dep].lastRead = static_cast<i32>(i);
        }
    }

    // The last live pass to draw on each resource: after it nothing continues on that target, so its multisampled attachments, resolved by
    // then, need not be kept.
    std::vector<i32>& lastWriter = last_writer_;
    lastWriter.assign(resources_.size(), -1);
    for (usize i = 0; i < passes_.size(); ++i) {
        if (live[i] && passes_[i].write < resources_.size()) lastWriter[passes_[i].write] = static_cast<i32>(i);
    }

    AsyncComputeFence pending = kNoAsyncComputeFence;
    std::vector<ResourceId> inFlight;
    std::vector<TextureHandle> inFlightTextures;
    auto touchesPending = [&](ResourceId id) {
        if (id >= resources_.size()) return false;
        const Resource& resource = resources_[id];
        // An opaque external framebuffer can alias a pooled attachment. The backbuffer cannot.
        if (resource.kind == Kind::ImportedTarget && resource.target != FramebufferHandle::Default &&
            resource.texture == TextureHandle::Invalid) return true;
        const auto tex = resource.texture;
        return std::find(inFlight.begin(), inFlight.end(), id) != inFlight.end() ||
               (tex != TextureHandle::Invalid &&
                std::find(inFlightTextures.begin(), inFlightTextures.end(), tex) != inFlightTextures.end());
    };

    for (usize i = 0; i < passes_.size(); ++i) {
        if (!live[i]) continue;
        PassDesc& pass = passes_[i];
        Resource& target = resources_[pass.write];

        if (target.kind == Kind::ImportedTexture) {
            ES_LOG_ERROR("RenderGraph: pass '{}' writes an imported texture", pass.name);
            continue;
        }

        FramebufferHandle fbo = FramebufferHandle::Default;
        if (target.kind == Kind::Transient) {
            if (target.pooled == kNoTarget) {
                target.pooled = acquire(target);
                if (target.pooled == kNoTarget) continue;
                target.texture = pool_.textureOf(target.pooled);
            }
            fbo = pool_.framebufferOf(target.pooled);
        } else {
            fbo = target.target;
        }

        // The pool can give the same texture a different graph id before the next pass.
        if (pending != kNoAsyncComputeFence &&
            (pass.compute || touchesPending(pass.write) ||
             std::any_of(pass.reads.begin(), pass.reads.end(), touchesPending) ||
             std::any_of(pass.dependencies.begin(), pass.dependencies.end(), touchesPending))) {
            device_.graphicsWaitOnAsyncComputeJob(pending);
            pending = kNoAsyncComputeFence;
        }

        if (timer_) timer_->begin(pass.name);
        if (pass.compute) {
            // A dispatch is not a draw: it runs between render passes, with nothing bound for it by the graph.
            // The pass before it is still open on a device that leaves one open until the next begins; a dispatch needs it closed.
            device_.endRenderPass();
            inputScratch_.clear();
            for (const ResourceId id : pass.reads) inputScratch_.push_back(textureOf(id));
            if (pass.execute) {
                PassContext ctx;
                ctx.width = target.width;
                ctx.height = target.height;
                ctx.inputs = &inputScratch_;
                ctx.output = target.texture;
                const bool scoped = pass.asyncCompute && !timer_ && device_.asyncComputeEnabled() &&
                                    device_.supportsAsyncCompute() && device_.beginAsyncComputeJob(pass.computePriority);
                pass.execute(ctx);
                if (scoped) {
                    pending = device_.endAsyncComputeJob();
                    if (pending != kNoAsyncComputeFence) {
                        inFlight = pass.reads;
                        inFlight.insert(inFlight.end(), pass.dependencies.begin(), pass.dependencies.end());
                        inFlight.push_back(pass.write);
                        inFlightTextures.clear();
                        for (ResourceId id : inFlight) inFlightTextures.push_back(textureOf(id));
                    }
                }
            }
            ++executed_;
            if (timer_) timer_->end();
            for (auto& res : resources_) {
                if (res.kind == Kind::Transient && res.lastRead == static_cast<i32>(i)) release(res);
            }
            continue;
        }

        if (pass.copyColorSamplesFrom != kNoResource) {
            device_.endRenderPass();
            if (!device_.copyColorSamples(framebufferOf(pass.copyColorSamplesFrom), fbo)) {
                ES_LOG_ERROR("RenderGraph: pass '{}' could not copy colour samples", pass.name);
            }
            ++executed_;
            if (timer_) timer_->end();
            for (auto& res : resources_) {
                if (res.kind == Kind::Transient && res.lastRead == static_cast<i32>(i)) release(res);
            }
            continue;
        }

        RenderPassDesc rp{};
        rp.target = fbo;
        rp.discardMultisampled = target.kind == Kind::Transient && lastWriter[pass.write] == static_cast<i32>(i);
        rp.discardDepth = pass.discardDepth;
        rp.clearColor = pass.clear;
        rp.clearDepth = pass.clearDepth;
        if (pass.clear) {
            for (u32 c = 0; c < 4; ++c) rp.clearColorValue[c] = pass.clearColor[c];
        }
        if (pass.clearViewportOnly && pass.viewportW > 0 && pass.viewportH > 0) {
            rp.clearX = static_cast<i32>(pass.viewportX);
            rp.clearY = static_cast<i32>(pass.viewportY);
            rp.clearW = pass.viewportW;
            rp.clearH = pass.viewportH;
        }
        device_.beginRenderPass(rp);
        if (pass.viewportW > 0 && pass.viewportH > 0) {
            device_.setViewport(pass.viewportX, pass.viewportY, pass.viewportW, pass.viewportH);
        } else {
            device_.setViewport(0, 0, target.width, target.height);
        }

        inputScratch_.clear();
        for (u32 unit = 0; unit < pass.reads.size(); ++unit) {
            const ResourceId id = pass.reads[unit];
            const TextureHandle tex = textureOf(id);
            device_.bindTexture(unit, tex);
            inputScratch_.push_back(tex);
        }

        if (pass.execute) {
            PassContext ctx;
            ctx.width = target.width;
            ctx.height = target.height;
            ctx.inputs = &inputScratch_;
            pass.execute(ctx);
        }
        ++executed_;
        if (timer_) timer_->end();

        // Recycled after the pass that last read it, which is what lets a linear
        // chain run on two physical targets without anyone arranging it.
        for (auto& res : resources_) {
            if (res.kind == Kind::Transient && res.lastRead == static_cast<i32>(i)) release(res);
        }
    }
    device_.graphicsWaitOnAsyncComputeJob(pending);
}

TextureHandle RenderGraph::textureOf(ResourceId id) const {
    if (id >= resources_.size()) return TextureHandle::Invalid;
    return resources_[id].texture;
}

TextureHandle RenderGraph::depthTextureOf(ResourceId id) const {
    if (id >= resources_.size()) return TextureHandle::Invalid;
    const Resource& res = resources_[id];
    if (res.kind != Kind::Transient || res.pooled == kNoTarget) return TextureHandle::Invalid;
    return pool_.depthTextureOf(res.pooled);
}

TextureHandle RenderGraph::gbufferTextureOf(ResourceId id) const {
    if (id >= resources_.size()) return TextureHandle::Invalid;
    const Resource& res = resources_[id];
    if (res.kind != Kind::Transient || res.pooled == kNoTarget) return TextureHandle::Invalid;
    return pool_.gbufferTextureOf(res.pooled);
}

TextureHandle RenderGraph::albedoTextureOf(ResourceId id) const {
    if (id >= resources_.size()) return TextureHandle::Invalid;
    const Resource& res = resources_[id];
    if (res.kind != Kind::Transient || res.pooled == kNoTarget) return TextureHandle::Invalid;
    return pool_.albedoTextureOf(res.pooled);
}

void RenderGraph::releasePool() {
    for (auto& res : resources_) {
        res.pooled = kNoTarget;
        if (res.kind == Kind::Transient) res.texture = TextureHandle::Invalid;
    }
    borrowed_.clear();
    pool_.clear();
}

}  // namespace esengine::rg
