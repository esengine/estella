// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Shader.hpp
 * @brief   Shader compile, link and uniforms.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

// Project includes
#include "../../core/Types.hpp"
#include "../../math/Math.hpp"
#include "../draw/DrawParams.hpp"
#include "./GfxEnums.hpp"

// Standard library
#include <initializer_list>
#include <functional>
#include <string>
#include <unordered_map>
#include <vector>

namespace esengine {

class GfxDevice;

struct AttribBinding {
    u32 index;
    const char* name;
};

/** @brief Which pipeline stage rejected a shader during compile/link. */
enum class ShaderStageFailure : u8 {
    None,
    Vertex,
    Fragment,
    Link,
};

// Forward declare Shader for the outcome struct.
class Shader;

/** @brief createEx's result: on failure the failed stage and raw log, for remapCompilerLog. */
struct ShaderCompileOutcome {
    Unique<Shader> shader;
    ShaderStageFailure failedStage = ShaderStageFailure::None;
    std::string log;
};

// =============================================================================
// Shader Class
// =============================================================================

/** @brief A linked shader program with cached uniform locations. */
class Shader {
public:
    Shader() = default;
    ~Shader();

    // Non-copyable
    Shader(const Shader&) = delete;
    Shader& operator=(const Shader&) = delete;

    // Movable
    Shader(Shader&& other) noexcept;
    Shader& operator=(Shader&& other) noexcept;

    // =========================================================================
    // Creation
    // =========================================================================

    /**
     * @brief Creates a shader from source code strings
     * @param vertexSrc Vertex shader GLSL source
     * @param fragmentSrc Fragment shader GLSL source
     * @return Unique pointer to the shader, or nullptr on failure
     */
    static Unique<Shader> create(GfxDevice& device, const std::string& vertexSrc, const std::string& fragmentSrc,
                                 GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300);

    /** @brief Create with attribute bindings applied before link; nullptr on failure. */
    static Unique<Shader> createWithBindings(GfxDevice& device,
                                              const std::string& vertexSrc, const std::string& fragmentSrc,
                                              std::initializer_list<AttribBinding> bindings,
                                              GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300,
                                              bool deferLink = false);

    /** @brief The source language this program was compiled from. */
    GfxShaderLanguage language() const { return language_; }

    /**
     * @brief Creates a shader from file paths
     * @param vertexPath Path to vertex shader file
     * @param fragmentPath Path to fragment shader file
     * @return Unique pointer to the shader, or nullptr on failure
     */
    static Unique<Shader> createFromFile(GfxDevice& device,
                                         const std::string& vertexPath, const std::string& fragmentPath);

    /**
     * @brief Creates a shader and exposes the driver log on failure
     *
     * Same behaviour as createWithBindings but returns a ShaderCompileOutcome
     * so callers (notably ShaderLoader) can remap the GL log back to the
     * original .esshader file and line numbers.
     */
    static ShaderCompileOutcome createEx(GfxDevice& device,
                                         const std::string& vertexSrc,
                                         const std::string& fragmentSrc,
                                         std::initializer_list<AttribBinding> bindings = {},
                                         GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300,
                                         bool deferLink = false, bool linkOnDemand = false);

    /**
     * @brief Runs @p fn on this shader once it has linked: at once for one that has.
     * @details What is done to a program only after it links (a sampler pinned to its unit) is handed here, so a shader made with deferLink is not
     *          waited for just to be finished.
     */
    void whenLinked(std::function<void(Shader&)> fn);

    // =========================================================================
    // Operations
    // =========================================================================

    /** @brief Binds the shader for rendering */
    void bind() const;

    /** @brief Unbinds the shader */
    void unbind() const;

    // =========================================================================
    // Uniforms
    // =========================================================================

    /**
     * @brief Sets an integer uniform
     * @param name Uniform name in shader
     * @param value Integer value
     */
    void setUniform(const std::string& name, i32 value) const;
    void setUniform(const std::string& name, f32 value) const;
    void setUniform(const std::string& name, const glm::vec2& value) const;
    void setUniform(const std::string& name, const glm::vec3& value) const;
    void setUniform(const std::string& name, const glm::vec4& value) const;
    void setUniform(const std::string& name, const glm::mat3& value) const;
    void setUniform(const std::string& name, const glm::mat4& value) const;

    void setUniform(i32 location, i32 value) const;
    void setUniform(i32 location, f32 value) const;
    void setUniform(i32 location, const glm::vec2& value) const;
    void setUniform(i32 location, const glm::vec3& value) const;
    void setUniform(i32 location, const glm::vec4& value) const;
    void setUniform(i32 location, const glm::mat3& value) const;
    void setUniform(i32 location, const glm::mat4& value) const;

    // =========================================================================
    // Attributes
    // =========================================================================

    /**
     * @brief Gets the location of a vertex attribute
     * @param name Attribute name in shader
     * @return Location, or -1 if not found
     */
    i32 getAttribLocation(const std::string& name) const;

    i32 getUniformLocation(const std::string& name) const;

    /** @brief Whether the program declares a uniform, without warning. */
    bool hasUniform(const std::string& name) const;

    /** @brief Returns reflected metadata for every active uniform, populated at link time */
    const std::vector<GfxUniformInfo>& getActiveUniforms() const { ensureLinked(); return activeUniforms_; }

    // =========================================================================
    // DrawParams (per-draw parameter block)
    // =========================================================================

    /** @brief Adopt the lifted DrawParams layout; setUniform then writes a zeroed CPU shadow. */
    void adoptDrawParams(DrawParamsLayout layout);

    /** @brief True when this program carries a DrawParams block. */
    bool hasDrawParams() const { return !drawParams_.empty(); }

    /** @brief Upload the shadow if dirty and bind it; call before drawing. */
    void commitParams();

    // =========================================================================
    // State
    // =========================================================================

    /**
     * @brief Checks if the shader compiled and linked successfully
     * @return True if the shader is usable
     */
    bool isValid() const { return program_ != ShaderHandle::Invalid; }

    /** @brief Gets the device program handle */
    ShaderHandle handle() const { return program_; }

    /** @brief Gets the program handle's raw value, for command payloads and sort keys */
    u32 getProgramId() const { return static_cast<u32>(program_); }

private:
    /**
     * @brief Compiles and links shader sources
     * @param vertexSrc Vertex shader source
     * @param fragmentSrc Fragment shader source
     * @return True on success
     */
    bool compile(const std::string& vertexSrc, const std::string& fragmentSrc,
                 const std::vector<AttribBinding>& bindings = {},
                 std::string* outLog = nullptr,
                 ShaderStageFailure* outFailedStage = nullptr,
                 GfxShaderLanguage language = GfxShaderLanguage::GLSL_ES300,
                 bool deferLink = false, bool linkOnDemand = false);

    void reflectActiveUniforms();

    /** @brief What is done to a linked program: reflect it, bind its blocks, pin its samplers, then whatever was asked for with whenLinked. */
    void finishLink();
    /** @brief Waits for the program to link if it was made with deferLink and nothing has needed it yet. */
    void ensureLinked() const;

    /** @brief Resolve + cache a uniform location; warns on miss only when asked. */
    i32 cacheUniformLocation(const std::string& name, bool warnOnMiss) const;

    /** @brief Writes a param into the shadow if `name` is a DrawParams member.
     *  @return True when consumed (caller must not fall through to a loose upload). */
    bool writeParam(const std::string& name, DrawParamType type, const void* src) const;

    GfxDevice* device_ = nullptr;  ///< Set by the create* factories; all GL goes through it.
    GfxShaderLanguage language_ = GfxShaderLanguage::GLSL_ES300;
    ShaderHandle program_ = ShaderHandle::Invalid;
    /// False from a deferLink creation until the program has linked and finishLink has run.
    mutable bool linked_ = true;
    std::vector<std::function<void(Shader&)>> afterLink_;

    /** @brief Cached uniform locations (mutable for const uniform setters) */
    mutable std::unordered_map<std::string, i32> uniformCache_;
    mutable std::unordered_map<std::string, i32> attribCache_;
    std::vector<GfxUniformInfo> activeUniforms_;

    DrawParamsLayout drawParams_;
    /// CPU shadow of the DrawParams block (mutable: the const name-based
    /// setUniform overloads write here, mirroring the mutable location cache).
    mutable std::vector<u8> paramsShadow_;
    mutable bool paramsDirty_ = false;
    BufferHandle paramsUbo_ = BufferHandle::Invalid;
};

}  // namespace esengine
