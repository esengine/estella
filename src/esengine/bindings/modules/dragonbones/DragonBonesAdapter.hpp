// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    DragonBonesAdapter.hpp
 * @brief   The host types DragonBones requires, for a module that has no scene
 *          graph and only hands posed triangles across a boundary.
 */
#pragma once

#include <cstdint>
#include <vector>

#include "dragonBones/DragonBonesHeaders.h"

#include "../spine/SkeletalModule.hpp"

DRAGONBONES_NAMESPACE_BEGIN

class EsTextureData : public TextureData {
    BIND_CLASS_TYPE_B(EsTextureData);

public:
    std::uint32_t textureId = 0;

    EsTextureData() = default;

    void _onClear() override {
        textureId = 0;
        TextureData::_onClear();
    }
};

class EsTextureAtlasData : public TextureAtlasData {
    BIND_CLASS_TYPE_B(EsTextureAtlasData);

public:
    /// Bound by setTexture after parsing, once the host has uploaded the page.
    std::uint32_t textureId = 0;

    EsTextureAtlasData() = default;

    void _onClear() override {
        textureId = 0;
        TextureAtlasData::_onClear();
    }

    TextureData* createTexture() const override { return BaseObject::borrowObject<EsTextureData>(); }

    void setTexture(std::uint32_t id) {
        textureId = id;
        for (const auto& pair : textures) {
            static_cast<EsTextureData*>(pair.second)->textureId = id;
        }
    }
};

/**
 * A slot that keeps its posed geometry instead of drawing it. A plain image or an
 * unweighted mesh is in slot-local space and needs the slot's global matrix; a
 * weighted mesh is already in armature space. DragonBones signals the latter by
 * calling `_identityTransform`; getting it backwards detaches weighted meshes.
 */
class EsSlot : public Slot {
    BIND_CLASS_TYPE_A(EsSlot);

public:
    std::vector<float> positions;  ///< x,y per vertex
    std::vector<float> uvs;        ///< u,v per vertex
    std::vector<std::uint16_t> indices;
    std::uint32_t textureId = 0;
    bool armatureSpace = false;

    /// Slot::init takes the two displays as opaque pointers and never dereferences
    /// them; `_display == _meshDisplay` is the only question ever asked of them.
    char rawDisplay = 0;
    char meshDisplay = 0;

    void _onClear() override {
        positions.clear();
        uvs.clear();
        indices.clear();
        textureId = 0;
        armatureSpace = false;
        Slot::_onClear();
    }

    /// @param tint  RGBA multiplied onto the slot's authored colour, not replacing it.
    void emit(es::skeletal::TriangleSink& sink, const float tint[4]) const;

protected:
    // — Scene-graph duties this module does not have —
    void _initDisplay(void*, bool) override {}
    void _disposeDisplay(void*, bool) override {}
    void _onUpdateDisplay() override {}
    void _addDisplay() override {}
    void _replaceDisplay(void*, bool) override {}
    void _removeDisplay() override {}
    void _updateZOrder() override {}
    void _updateVisible() override {}
    void _updateBlendMode() override {}
    void _updateColor() override {}

    // — The ones that carry geometry —
    void _updateFrame() override;
    void _updateMesh() override;
    void _updateTransform() override { armatureSpace = false; }
    void _identityTransform() override { armatureSpace = true; }
};

class EsArmatureProxy : public IArmatureProxy {
public:
    ~EsArmatureProxy() override = default;

    void dbInit(Armature* armatureValue) override { _armature = armatureValue; }
    void dbClear() override { _armature = nullptr; }
    void dbUpdate() override {}
    void dispose(bool disposeProxy) override;
    Armature* getArmature() const override { return _armature; }
    Animation* getAnimation() const override { return _armature ? _armature->getAnimation() : nullptr; }

    bool hasDBEventListener(const std::string&) const override { return false; }
    void addDBEventListener(const std::string&, const std::function<void(EventObject*)>&) override {}
    void removeDBEventListener(const std::string&, const std::function<void(EventObject*)>&) override {}
    void dispatchDBEvent(const std::string&, EventObject*) override {}

private:
    Armature* _armature = nullptr;
};

/// Nothing listens: events leave through the module's own ABI, not this one.
class EsEventDispatcher : public IEventDispatcher {
public:
    ~EsEventDispatcher() override = default;
    bool hasDBEventListener(const std::string&) const override { return false; }
    void addDBEventListener(const std::string&, const std::function<void(EventObject*)>&) override {}
    void removeDBEventListener(const std::string&, const std::function<void(EventObject*)>&) override {}
    void dispatchDBEvent(const std::string&, EventObject*) override {}
};

class EsFactory : public BaseFactory {
public:
    EsFactory();
    ~EsFactory() override;

    static EsFactory& instance();

    /**
     * Recycles what the last frame retired and drains the event queue. Call once per
     * frame before advancing armatures: the buffer finished animation states go to
     * is emptied only here, so skipping it grows the pool for the life of the app.
     */
    void advanceTime(float passedTime);

    /// Null when this data holds no such armature.
    Armature* buildArmature(const std::string& armatureName, const std::string& dragonBonesName);

protected:
    EsEventDispatcher _eventDispatcher;

    TextureAtlasData* _buildTextureAtlasData(TextureAtlasData* textureAtlasData, void* textureAtlas) const override;
    Armature* _buildArmature(const BuildArmaturePackage& dataPackage) const override;
    Slot* _buildSlot(const BuildArmaturePackage& dataPackage, const SlotData* slotData, Armature* armature) const override;
};

DRAGONBONES_NAMESPACE_END
