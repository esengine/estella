// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#pragma once

#include "esengine/core/Hash.hpp"

#include <atomic>
#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

namespace eshost {

/** Stores Dawn's opaque compiler blobs in the app's reclaimable cache directory. */
class DawnDiskCache {
public:
    bool open(const std::string& root) {
        if (root.empty()) return false;
        dir_ = std::filesystem::u8path(root) / "dawn-pipelines-v1";
        std::error_code ec;
        std::filesystem::create_directories(dir_, ec);
        return !ec && std::filesystem::is_directory(dir_, ec);
    }

    size_t load(const esengine::u8* key, size_t keySize, esengine::u8* value, size_t valueSize) const {
        if (keySize == 0 || keySize >= kEntryLimit - sizeof(Header)) return 0;
        std::ifstream in(slot(key, keySize), std::ios::binary | std::ios::ate);
        const auto bytes = in.tellg();
        if (bytes <= 0 || bytes > kEntryLimit) return 0;
        in.seekg(0);
        Header h{};
        if (!in.read(reinterpret_cast<char*>(&h), sizeof(h)) || h.keySize != keySize || h.valueSize == 0 ||
            h.valueSize > kEntryLimit - sizeof(h) - keySize ||
            static_cast<esengine::u64>(bytes) != sizeof(h) + keySize + h.valueSize) return 0;
        std::vector<esengine::u8> stored(keySize);
        if (!in.read(reinterpret_cast<char*>(stored.data()), keySize) || std::memcmp(stored.data(), key, keySize) != 0) return 0;
        // Dawn asks for the size first, then reads the entry. Replacement between those calls is a cache miss.
        if (valueSize == 0) return static_cast<size_t>(h.valueSize);
        if (valueSize != h.valueSize || !in.read(reinterpret_cast<char*>(value), valueSize)) return 0;
        return digest(value, valueSize) == h.digest ? valueSize : 0;
    }

    void store(const esengine::u8* key, size_t keySize, const esengine::u8* value, size_t valueSize) {
        if (keySize == 0 || keySize >= kEntryLimit - sizeof(Header) ||
            valueSize == 0 || valueSize > kEntryLimit - sizeof(Header) - keySize) return;
        const auto path = slot(key, keySize);
        auto temp = path;
        temp += "-" + std::to_string(writer_) + "-" + std::to_string(sequence_.fetch_add(1, std::memory_order_relaxed)) + ".tmp";
        const Header h{keySize, valueSize, digest(value, valueSize)};
        std::ofstream out(temp, std::ios::binary | std::ios::trunc);
        out.write(reinterpret_cast<const char*>(&h), sizeof(h));
        out.write(reinterpret_cast<const char*>(key), keySize);
        out.write(reinterpret_cast<const char*>(value), valueSize);
        out.close();
        std::error_code ec;
        if (out) std::filesystem::rename(temp, path, ec);
        if (!out || ec) std::filesystem::remove(temp, ec);
    }

private:
    struct Header { esengine::u64 keySize, valueSize, digest; };
    // Fixed slots bound the cache across launches and driver versions. A collision replaces the slot;
    // its full key is checked on read, so a collision can only cost a compile.
    static constexpr size_t kSlots = 512;
    static constexpr size_t kEntryLimit = 512 * 1024;

    static esengine::u64 digest(const void* bytes, size_t size) {
        return esengine::hash::fnv1aBytes(esengine::hash::kFnv64Offset, bytes, size);
    }

    std::filesystem::path slot(const void* key, size_t size) const {
        return dir_ / std::to_string(digest(key, size) % kSlots);
    }

    std::filesystem::path dir_;
    const esengine::u64 writer_ = esengine::hash::combine(
        std::chrono::steady_clock::now().time_since_epoch().count(), reinterpret_cast<std::uintptr_t>(this));
    std::atomic<esengine::u64> sequence_{0};
};

}  // namespace eshost
