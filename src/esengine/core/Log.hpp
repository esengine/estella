// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    Log.hpp
 * @brief   Leveled logging with `{}` formatting, sinks, and the assert / verify guards.
 */
#pragma once

// =============================================================================
// Includes
// =============================================================================

#include "Types.hpp"

#include <atomic>
#include <cstdlib>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <type_traits>
#include <vector>

namespace esengine {

// =============================================================================
// Log Level
// =============================================================================

/** Ordered from most verbose to most severe; messages below the threshold are dropped. */
enum class LogLevel : u8 {
    Trace = 0,
    Debug = 1,
    Info = 2,
    Warn = 3,
    Error = 4,
    Fatal = 5
};

struct LogEntry {
    LogLevel level;
    std::string message;
    u64 timestamp;
};

using LogSink = std::function<void(const LogEntry&)>;

// =============================================================================
// Log Class
// =============================================================================

/**
 * Static logging interface with `{}` placeholders, e.g.
 * `Log::info("Player {} scored {} points", name, score)`. `{:.Nf}` sets float
 * precision. The ES_LOG_* macros strip Trace and Debug from release builds.
 */
class Log {
public:
    static void init();

    static void shutdown();

    static void setLevel(LogLevel level);

    static LogLevel getLevel();

    /** Returns an id for removeSink. */
    static u32 addSink(LogSink sink);

    static void removeSink(u32 sinkId);

    // =========================================================================
    // Logging Methods
    // =========================================================================

    template<typename... Args>
    static void trace(const char* fmt, Args&&... args) {
        log(LogLevel::Trace, fmt, std::forward<Args>(args)...);
    }

    template<typename... Args>
    static void debug(const char* fmt, Args&&... args) {
        log(LogLevel::Debug, fmt, std::forward<Args>(args)...);
    }

    template<typename... Args>
    static void info(const char* fmt, Args&&... args) {
        log(LogLevel::Info, fmt, std::forward<Args>(args)...);
    }

    template<typename... Args>
    static void warn(const char* fmt, Args&&... args) {
        log(LogLevel::Warn, fmt, std::forward<Args>(args)...);
    }

    template<typename... Args>
    static void error(const char* fmt, Args&&... args) {
        log(LogLevel::Error, fmt, std::forward<Args>(args)...);
    }

    template<typename... Args>
    static void fatal(const char* fmt, Args&&... args) {
        log(LogLevel::Fatal, fmt, std::forward<Args>(args)...);
    }

private:
    static std::atomic<LogLevel> level_;
    using Sinks = std::vector<std::pair<u32, std::shared_ptr<LogSink>>>;
    static Sinks sinks_;
    static std::mutex sinks_mutex_;
    static u32 nextSinkId_;

    template<typename... Args>
    static void log(LogLevel level, const char* fmt, Args&&... args) {
        if (level < level_.load(std::memory_order_relaxed)) return;

        std::string message;
        formatTo(message, fmt, std::forward<Args>(args)...);
        emit(level, message);
    }

    // Not a template and not a stream: a stream here pulled libc++'s whole
    // iostream and locale machinery into every build to print a line.
    static void emit(LogLevel level, const std::string& message);
    static void notifySinks(LogLevel level, const std::string& message);
    static const char* levelToString(LogLevel level);

    // Kept out of the template so each argument type costs a call, not a copy of the formatting.
    static void appendSigned(std::string& out, i64 value);
    static void appendUnsigned(std::string& out, u64 value);
    static void appendFloat(std::string& out, double value, int precision);
    static void appendPointer(std::string& out, const void* value);
    /// The digits of a "{:.Nf}" spec, or -1 when the spec asks for none. Never throws: a malformed spec is a plain value.
    static int precisionOf(const char* spec, const char* end);

    static void formatTo(std::string& out, const char* fmt) {
        out += fmt;
    }

    template<typename T, typename... Args>
    static void formatTo(std::string& out, const char* fmt, T&& value, Args&&... args) {
        while (*fmt) {
            if (*fmt == '{') {
                const char* start = fmt + 1;
                const char* end = start;
                while (*end && *end != '}') ++end;

                if (*end == '}') {
                    appendValue(out, value, precisionOf(start, end));
                    formatTo(out, end + 1, std::forward<Args>(args)...);
                    return;
                }
            }
            out.push_back(*fmt++);
        }
    }

    template<typename T>
    static void appendValue(std::string& out, const T& value, int precision) {
        using D = std::remove_cv_t<std::remove_reference_t<T>>;
        if constexpr (std::is_same_v<D, bool>) {
            out.push_back(value ? '1' : '0');
        } else if constexpr (std::is_same_v<D, char> || std::is_same_v<D, signed char> || std::is_same_v<D, unsigned char>) {
            out.push_back(static_cast<char>(value));
        } else if constexpr (std::is_enum_v<D>) {
            appendValue(out, static_cast<std::conditional_t<std::is_signed_v<std::underlying_type_t<D>>, i64, u64>>(value), precision);
        } else if constexpr (std::is_integral_v<D>) {
            if constexpr (std::is_signed_v<D>) appendSigned(out, static_cast<i64>(value));
            else appendUnsigned(out, static_cast<u64>(value));
        } else if constexpr (std::is_floating_point_v<D>) {
            appendFloat(out, static_cast<double>(value), precision);
        } else if constexpr (std::is_same_v<D, const char*> || std::is_same_v<D, char*>) {
            if (value) out += value;
        } else if constexpr (std::is_convertible_v<const D&, std::string_view>) {
            out += std::string_view(value);
        } else {
            static_assert(std::is_pointer_v<D>, "Log cannot format this argument type");
            appendPointer(out, static_cast<const void*>(value));
        }
    }
};

// =============================================================================
// Logging Macros
// =============================================================================

#ifdef ES_DEBUG
    #define ES_LOG_TRACE(...) ::esengine::Log::trace(__VA_ARGS__)
    #define ES_LOG_DEBUG(...) ::esengine::Log::debug(__VA_ARGS__)
#else
    #define ES_LOG_TRACE(...) ((void)0)
    #define ES_LOG_DEBUG(...) ((void)0)
#endif

#define ES_LOG_INFO(...)  ::esengine::Log::info(__VA_ARGS__)
#define ES_LOG_WARN(...)  ::esengine::Log::warn(__VA_ARGS__)
#define ES_LOG_ERROR(...) ::esengine::Log::error(__VA_ARGS__)
#define ES_LOG_FATAL(...) ::esengine::Log::fatal(__VA_ARGS__)

// =============================================================================
// Assert Macro
// =============================================================================

/** Debug-only check for pure-logic invariants; stripped in release builds. */
#ifdef ES_DEBUG
    #define ES_ASSERT(condition, message)                                           \
        do {                                                                        \
            if (!(condition)) {                                                     \
                ES_LOG_FATAL("Assertion failed: {} at {}:{}", message, __FILE__, __LINE__); \
                std::abort();                                                       \
            }                                                                       \
        } while (false)
#else
    #define ES_ASSERT(condition, message) ((void)0)
#endif

// =============================================================================
// Verify Macro (always-on boundary guard)
// =============================================================================

namespace detail {

/**
 * Called whenever an ES_VERIFY / ES_VERIFY_FATAL condition fails, so a failure
 * is observable: safety tests install a counter, a dev build can abort. Null by
 * default. Not thread-safe to set: install once at startup or in a test.
 */
using VerifyHook = void (*)(const char* cond, const char* file, int line);

inline VerifyHook& verifyHook() {
    static VerifyHook hook = nullptr;
    return hook;
}

}  // namespace detail

/**
 * Always-on guard for checks that prevent OOB / overflow / UB on runtime or
 * external data. On failure it logs, fires detail::verifyHook(), then runs the
 * recovery statement(s) in `...` (e.g. `return false`). The recovery must be
 * true; where it would be a stand-in the caller writes through, use ES_VERIFY_FATAL.
 */
#define ES_VERIFY(cond, ...)                                                    \
    do {                                                                        \
        if (!(cond)) [[unlikely]] {                                             \
            ES_LOG_ERROR("Verify failed: ({}) at {}:{}", #cond, __FILE__, __LINE__); \
            if (auto _es_vh = ::esengine::detail::verifyHook()) {              \
                _es_vh(#cond, __FILE__, __LINE__);                              \
            }                                                                   \
            __VA_ARGS__;                                                        \
        }                                                                       \
    } while (false)

/**
 * Always-on guard for invariants with no safe recovery (e.g. a `T&` accessor
 * with nothing to return): aborts with a diagnostic instead of a silent SEGV.
 * Prefer ES_VERIFY whenever a sane fallback exists.
 */
#define ES_VERIFY_FATAL(cond, message)                                          \
    do {                                                                        \
        if (!(cond)) [[unlikely]] {                                             \
            ES_LOG_FATAL("Fatal: {} ({}) at {}:{}", message, #cond, __FILE__, __LINE__); \
            if (auto _es_vh = ::esengine::detail::verifyHook()) {              \
                _es_vh(#cond, __FILE__, __LINE__);                              \
            }                                                                   \
            std::abort();                                                       \
        }                                                                       \
    } while (false)

}  // namespace esengine
