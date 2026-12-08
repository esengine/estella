// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include <doctest.h>

#include "../../native/host/render/DawnDiskCache.hpp"

#include <array>

TEST_CASE("Dawn disk cache reopens entries and rejects a different key or damaged blob") {
    namespace fs = std::filesystem;
    using esengine::u8;
    struct TempDir {
        fs::path path = fs::temp_directory_path() / ("estella-dawn-cache-test-" + std::to_string(
            std::chrono::steady_clock::now().time_since_epoch().count()));
        ~TempDir() { std::error_code ec; fs::remove_all(path, ec); }
    } dir;
    const auto utf8 = dir.path.u8string();
    const std::string root(utf8.begin(), utf8.end());
    const std::array<u8, 3> key{1, 2, 3};
    const std::array<u8, 4> blob{17, 29, 44, 63};
    eshost::DawnDiskCache first;
    REQUIRE(first.open(root));
    CHECK(first.load(key.data(), key.size(), nullptr, 0) == 0);
    first.store(key.data(), key.size(), blob.data(), blob.size());

    eshost::DawnDiskCache reopened;
    REQUIRE(reopened.open(root));
    REQUIRE(reopened.load(key.data(), key.size(), nullptr, 0) == blob.size());
    std::array<u8, 4> read{};
    CHECK(reopened.load(key.data(), key.size(), read.data(), read.size() - 1) == 0);
    REQUIRE(reopened.load(key.data(), key.size(), read.data(), read.size()) == read.size());
    CHECK(read == blob);

    const auto slot = fs::directory_iterator(dir.path / "dawn-pipelines-v1")->path();
    {
        std::fstream damaged(slot, std::ios::binary | std::ios::in | std::ios::out);
        damaged.seekp(-1, std::ios::end);
        damaged.put('\0');
        REQUIRE(damaged.good());
    }
    CHECK(reopened.load(key.data(), key.size(), read.data(), read.size()) == 0);
    reopened.store(key.data(), key.size(), blob.data(), blob.size());
    CHECK(reopened.load(key.data(), key.size(), read.data(), read.size()) == read.size());

    const auto bucket = [](const auto& k) {
        return esengine::hash::fnv1aBytes(esengine::hash::kFnv64Offset, k.data(), k.size()) % 512;
    };
    std::array<u8, 3> other{};
    for (unsigned candidate = 0; candidate < 65536; ++candidate) {
        other = {0, static_cast<u8>(candidate >> 8), static_cast<u8>(candidate)};
        if (bucket(other) == bucket(key)) break;
    }
    REQUIRE(bucket(other) == bucket(key));
    CHECK(reopened.load(other.data(), other.size(), nullptr, 0) == 0);
    reopened.store(other.data(), other.size(), blob.data(), blob.size());
    CHECK(reopened.load(key.data(), key.size(), nullptr, 0) == 0);
    CHECK(reopened.load(other.data(), other.size(), read.data(), read.size()) == read.size());
}
