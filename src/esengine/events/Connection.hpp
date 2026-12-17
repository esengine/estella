// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Connection.hpp
 * @brief   RAII handles that disconnect a signal callback when destroyed.
 */

#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "../core/Types.hpp"

#include <functional>

namespace esengine {

// =============================================================================
// Type Definitions
// =============================================================================

using CallbackId = u64;
constexpr CallbackId INVALID_CALLBACK_ID = 0;

// =============================================================================
// Connection Class
// =============================================================================

/** Disconnects its callback when destroyed. Move-only, so a copy cannot disconnect it early. */
class Connection {
public:
    using DisconnectFunc = std::function<void(CallbackId)>;

    Connection() = default;

    Connection(CallbackId id, DisconnectFunc disconnectFunc)
        : id_(id), disconnectFunc_(std::move(disconnectFunc)) {}

    ~Connection() {
        disconnect();
    }

    Connection(Connection&& other) noexcept
        : id_(other.id_), disconnectFunc_(std::move(other.disconnectFunc_)) {
        other.id_ = INVALID_CALLBACK_ID;
        other.disconnectFunc_ = nullptr;
    }

    Connection& operator=(Connection&& other) noexcept {
        if (this != &other) {
            disconnect();
            id_ = other.id_;
            disconnectFunc_ = std::move(other.disconnectFunc_);
            other.id_ = INVALID_CALLBACK_ID;
            other.disconnectFunc_ = nullptr;
        }
        return *this;
    }

    Connection(const Connection&) = delete;
    Connection& operator=(const Connection&) = delete;

    void disconnect() {
        if (isConnected() && disconnectFunc_) {
            disconnectFunc_(id_);
            id_ = INVALID_CALLBACK_ID;
            disconnectFunc_ = nullptr;
        }
    }

    [[nodiscard]] bool isConnected() const {
        return id_ != INVALID_CALLBACK_ID;
    }

    [[nodiscard]] CallbackId getId() const {
        return id_;
    }

    /** Gives up ownership without disconnecting; the callback stays registered. */
    CallbackId release() {
        CallbackId id = id_;
        id_ = INVALID_CALLBACK_ID;
        disconnectFunc_ = nullptr;
        return id;
    }

private:
    CallbackId id_ = INVALID_CALLBACK_ID;
    DisconnectFunc disconnectFunc_ = nullptr;
};

class ScopedConnection {
public:
    ScopedConnection() = default;

    explicit ScopedConnection(Connection&& conn)
        : connection_(std::move(conn)) {}

    ScopedConnection(ScopedConnection&&) noexcept = default;
    ScopedConnection& operator=(ScopedConnection&&) noexcept = default;

    ScopedConnection(const ScopedConnection&) = delete;
    ScopedConnection& operator=(const ScopedConnection&) = delete;

    [[nodiscard]] bool isConnected() const {
        return connection_.isConnected();
    }

    void disconnect() {
        connection_.disconnect();
    }

    Connection& get() {
        return connection_;
    }

private:
    Connection connection_;
};

/** Connections that are disconnected together, typically when their owner is destroyed. */
class ConnectionHolder {
public:
    ConnectionHolder() = default;
    ~ConnectionHolder() = default;

    ConnectionHolder(ConnectionHolder&&) noexcept = default;
    ConnectionHolder& operator=(ConnectionHolder&&) noexcept = default;

    ConnectionHolder(const ConnectionHolder&) = delete;
    ConnectionHolder& operator=(const ConnectionHolder&) = delete;

    void add(Connection&& conn) {
        connections_.push_back(std::move(conn));
    }

    void disconnectAll() {
        connections_.clear();
    }

    [[nodiscard]] usize size() const {
        return connections_.size();
    }

    [[nodiscard]] bool empty() const {
        return connections_.empty();
    }

private:
    std::vector<Connection> connections_;
};

}  // namespace esengine
