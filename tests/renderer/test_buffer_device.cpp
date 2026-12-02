// Native MSVC/CTest harness for Buffer + CustomGeometry (GfxDevice).
//
// Compiles the converted Buffer.cpp + CustomGeometry.cpp against MockGfxDevice.
// Linking proves they no longer touch GL; the asserts confirm create/upload/
// layout-registration/bind/delete all route through GfxDevice.

#include "MockGfxDevice.hpp"
#include "esengine/renderer/rhi/Buffer.hpp"
#include "esengine/renderer/draw/CustomGeometry.hpp"

#include <cstdio>
#include <vector>

using namespace esengine;

static int g_failures = 0;
#define CHECK(cond, msg)                                                        \
    do {                                                                        \
        if (!(cond)) { std::printf("FAIL: %s\n", msg); ++g_failures; }          \
        else { std::printf("ok:   %s\n", msg); }                                \
    } while (0)

int main() {
    {
        MockGfxDevice d;
        VertexLayoutDesc desc;
        desc.attributeCount = MAX_VERTEX_ATTRIBUTES + 1;
        CHECK(d.createVertexLayout(desc) == VertexLayoutHandle::Invalid && d.createVertexLayoutCalls == 0,
              "an oversized layout never reaches the backend");

        desc.attributeCount = MAX_VERTEX_ATTRIBUTES;
        desc.attributes[MAX_VERTEX_ATTRIBUTES - 1].bufferSlot = 1;
        const auto layout = d.createVertexLayout(desc);
        CHECK(layout != VertexLayoutHandle::Invalid && d.vertexLayoutDesc(layout)->attributes[MAX_VERTEX_ATTRIBUTES - 1].bufferSlot == 1,
              "the last attribute in a full two-stream layout is retained");
    }

    // --- VertexBuffer ---
    {
        MockGfxDevice d;
        float verts[] = { 0, 0, 1, 1, 2, 2, 3, 3 };
        {
            auto vbo = VertexBuffer::createRaw(d, GfxContent::retained(), verts, sizeof(verts));
            CHECK(vbo != nullptr, "VertexBuffer::createRaw returns a buffer");
            CHECK(d.createBufferCalls == 1, "createRaw -> device.createBuffer");
            CHECK(d.lastCreateBufferHadData, "createRaw uploads its initial data at creation");
            CHECK(d.lastBufferDesc.usage == GfxBufferUsage::Vertex, "createRaw declares Vertex usage");
            CHECK(d.lastBufferDesc.size == sizeof(verts), "createRaw sizes the buffer to the data");
            CHECK(vbo->handle() == BufferHandle{1}, "buffer handle is device-assigned");
            vbo->setDataRaw(verts, sizeof(verts));
            CHECK(d.updateBufferCalls == 1, "setDataRaw -> device.updateBuffer");
        }
        CHECK(d.deleteBufferCalls == 1, "destructor -> device.deleteBuffer");
    }

    // --- IndexBuffer ---
    {
        MockGfxDevice d;
        u32 idx[] = { 0, 1, 2, 2, 3, 0 };
        auto ibo = IndexBuffer::create(d, GfxContent::retained(), idx, 6);
        CHECK(ibo != nullptr, "IndexBuffer::create returns a buffer");
        CHECK(d.createBufferCalls == 1 && d.lastCreateBufferHadData, "create -> device.createBuffer with data");
        CHECK(d.lastBufferDesc.usage == GfxBufferUsage::Index, "create declares Index usage");
        CHECK(ibo->getCount() == 6, "index count stored");
        CHECK(!ibo->is16Bit(), "u32 indices not flagged 16-bit");
    }

    // --- CustomGeometry end-to-end (init + indices + bind, all via device) ---
    {
        MockGfxDevice d;
        float verts[] = { 0, 0, 0, 0, 1, 1, 1, 1 };  // 2 verts, stride 16
        u16 idx[] = { 0, 1, 2 };
        CustomGeometry geom;
        geom.init(d, verts, 8, VertexLayout{
            { ShaderDataType::Float2, "a_position" },
            { ShaderDataType::Float2, "a_texCoord" },
        });
        CHECK(geom.isValid(), "CustomGeometry initialized");
        CHECK(d.createBufferCalls == 1, "geom.init creates a VBO via device");
        CHECK(d.createVertexLayoutCalls == 1, "geom.init registers its vertex layout via device");
        CHECK(d.lastVertexLayoutDesc.attributeCount == 2, "layout carries one entry per attribute");
        CHECK(d.lastVertexLayoutDesc.strides[0] == 16, "layout carries the vertex stride");
        CHECK(geom.layoutHandle() != VertexLayoutHandle::Invalid, "geometry exposes its layout handle");

        geom.setIndices(idx, 3);
        CHECK(geom.hasIndices() && geom.getIndexCount() == 3, "geom.setIndices stored an index buffer");
        CHECK(d.createBufferCalls == 2, "geom.setIndices creates an IBO via device");

        geom.bind(d);
        CHECK(d.setVertexBufferCalls == 1 && d.setIndexBufferCalls == 1,
              "geom.bind sets the vertex + index buffers via device");
    }

    // --- CustomGeometry: an empty vertex layout must not divide-by-zero ---
    // stride 0 would trap on the vertexCount divide; init must bail gracefully.
    {
        MockGfxDevice d;
        float verts[] = { 0, 0, 0, 0 };
        CustomGeometry geom;
        geom.init(d, verts, 4, VertexLayout{});  // empty layout -> stride 0
        CHECK(!geom.isValid(), "init with an empty layout leaves the geometry invalid (no crash)");
        CHECK(d.createBufferCalls == 0, "no VBO is created for an empty layout");
        CHECK(d.createVertexLayoutCalls == 0, "no device layout is registered for an empty layout");
        geom.bind(d);
        CHECK(d.setVertexBufferCalls == 0, "bind on an empty-layout geometry is a no-op");
    }

    // Storage follows allocations, not uploads or framebuffer references.
    {
        MockGfxDevice d;
        const auto buffer = d.createBuffer({GfxBufferUsage::Vertex, 32, true}, GfxContent::transient(), nullptr);
        TextureDesc image; image.width = 8; image.height = 4; image.mipmaps = true;
        const auto texture = d.createTexture(image, GfxContent::transient(), nullptr);
        CHECK(d.estimatedGpuBytes() == 32 + 172, "estimate includes buffer capacity and the whole mip chain");
        d.resizeBuffer(buffer, 128, nullptr);
        CHECK(d.estimatedGpuBytes() == 128 + 172, "buffer growth updates its allocated storage");
        TextureDesc target; target.width = 16; target.height = 8; target.samples = 4;
        const auto color = d.createTexture(target, GfxContent::transient(), nullptr);
        target.format = GfxPixelFormat::Depth24Stencil8;
        const auto depth = d.createTexture(target, GfxContent::transient(), nullptr);
        FramebufferDesc fb; fb.color0 = color; fb.depthStencil = depth;
        const auto first = d.createFramebuffer(fb), second = d.createFramebuffer(fb);
        CHECK(d.estimatedGpuBytes() == 128 + 172 + 4096, "shared MSAA/depth attachments count once");
        d.deleteFramebuffer(first); d.deleteFramebuffer(second);
        CHECK(d.estimatedGpuBytes() == 128 + 172 + 4096, "dropping framebuffer references keeps attachment storage");
        d.deleteTexture(color); d.deleteTexture(depth); d.deleteTexture(texture); d.deleteBuffer(buffer);
        CHECK(d.estimatedGpuBytes() == 0, "destroyed allocations leave no estimated bytes");
        TextureDesc compressed; compressed.width = 10; compressed.height = 9;
        const auto packed = d.createCompressedTexture(compressed, GfxContent::transient(),
            GfxCompressedFormat::S3TC_DXT1, nullptr, 0, 3);
        CHECK(d.estimatedGpuBytes() == 72 + 16 + 8, "compressed edge blocks and supplied mip levels use block storage");
        d.deleteTexture(packed);
        d.createBufferSucceeds = false;
        d.createBuffer({GfxBufferUsage::Vertex, 4096, false}, GfxContent::transient(), nullptr);
        CHECK(d.estimatedGpuBytes() == 0, "failed allocations do not inflate memory");
        d.createBufferSucceeds = true;
        const std::vector<u8> retainedBytes(256, 7);
        const auto retained = d.createBuffer({GfxBufferUsage::Uniform, 256, false}, GfxContent::retained(), retainedBytes.data());
        CHECK(d.retainedUniformEquals(retained, retainedBytes.data(), 256), "initialized uniform bytes match");
        CHECK(!d.retainedUniformEquals(retained, retainedBytes.data(), 255), "a partial buffer never matches");
        auto changedBytes = retainedBytes;
        changedBytes.back() = 8;
        CHECK(!d.retainedUniformEquals(retained, changedBytes.data(), 256), "a changed byte requires an upload");
        d.updateBuffer(retained, 252, changedBytes.data() + 252, 4);
        CHECK(d.retainedUniformEquals(retained, changedBytes.data(), 256), "partial uploads update the retained bytes");
        d.notifyDeviceLost(GfxDeviceLostReason::ContextLost, "test");
        CHECK(d.estimatedGpuBytes() == 0, "a lost device has no live GPU storage");
        CHECK(!d.retainedUniformEquals(retained, changedBytes.data(), 256), "unrealized storage cannot skip an upload");
        CHECK(d.recoverDevice(), "device recovery succeeds");
        CHECK(d.estimatedGpuBytes() == 256, "recovery restores storage without counting CPU retention twice");
        CHECK(d.retainedUniformEquals(retained, changedBytes.data(), 256), "replayed storage matches the latest contents");
        d.deleteBuffer(retained);
        CHECK(!d.retainedUniformEquals(retained, changedBytes.data(), 256), "a deleted buffer does not match");
    }

    if (g_failures == 0) {
        std::printf("\nALL BUFFER/GEOMETRY TESTS PASSED\n");
        return 0;
    }
    std::printf("\n%d FAILURE(S)\n", g_failures);
    return 1;
}
