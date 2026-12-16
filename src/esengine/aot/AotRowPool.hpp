// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    AotRowPool.hpp
 * @brief   The threads a compiled system's independent row loop runs on.
 *
 * @details A system's row loop whose rows touch nothing in common (the
 *          compiler proves it: compiler/core/src/parallel.ts) calls the
 *          `parallel` entry of its EsSysCtx with a job and a count; this is
 *          that entry. The rows are split into ranges, the calling thread
 *          takes ranges too, and the call returns once every range is done —
 *          the same answer as the loop as written, in any order.
 *
 *          Idle workers wait on a condition variable and spin for nothing.
 *          One loop at a time: a call made while another runs, from any
 *          thread, runs its rows itself. A build without threads (the web
 *          engine) has no pool, and its systems run each loop as written.
 */
#pragma once

#include <cstdint>

#include "estella_abi.h"

#if !defined(__EMSCRIPTEN__) || defined(__EMSCRIPTEN_PTHREADS__)
#define ES_AOT_ROW_POOL 1
#include <algorithm>
#include <atomic>
#include <condition_variable>
#include <cstdlib>
#include <mutex>
#include <thread>
#include <vector>
#endif

namespace esengine::aot {

#if defined(ES_AOT_ROW_POOL)

class RowPool {
public:
    /**
     * The engine's pool, started on first use: one worker per hardware thread
     * but the caller's. ESTELLA_AOT_WORKERS sets the count; 0, or a single
     * core, leaves none, and every loop runs on the calling thread.
     */
    static RowPool& shared() {
        static RowPool pool(workerCount());
        return pool;
    }

    /** The es_parallel_fn a host puts in EsSysCtx::parallel. */
    static void parallelFor(void* job, std::uint32_t count, es_row_body body) {
        shared().run(job, count, body);
    }

    /** Workers besides the calling thread. */
    std::size_t workers() const { return threads_.size(); }

    RowPool(const RowPool&) = delete;
    RowPool& operator=(const RowPool&) = delete;

    ~RowPool() {
        {
            std::lock_guard<std::mutex> lock(m_);
            stop_ = true;
        }
        wake_.notify_all();
        for (std::thread& t : threads_) t.join();
    }

    /** body(job, lo, hi) over ranges covering [0, count), every one done when this returns. */
    void run(void* job, std::uint32_t count, es_row_body body) {
        if (count == 0) return;
        if (threads_.empty() || busy_.exchange(true)) {
            body(job, 0, count);
            return;
        }
        // Ranges enough that a slow thread does not hold the rest up, and none
        // so small that handing one out costs more than its rows.
        const std::uint32_t parts = static_cast<std::uint32_t>((threads_.size() + 1) * 4);
        Task task;
        task.job = job;
        task.body = body;
        task.count = count;
        task.span = std::max<std::uint32_t>(64u, (count + parts - 1) / parts);
        task.ranges = (count + task.span - 1) / task.span;
        task.remaining = task.ranges;
        {
            std::lock_guard<std::mutex> lock(m_);
            task_ = &task;
            ++generation_;
        }
        wake_.notify_all();
        drain(task);
        {
            // Done, and no worker still holding this task: it lives on this stack.
            std::unique_lock<std::mutex> lock(m_);
            done_.wait(lock, [&] { return task.remaining == 0 && joined_ == 0; });
            task_ = nullptr;
        }
        busy_ = false;
    }

private:
    /** One loop handed out: its ranges taken by index, counted down as they finish. */
    struct Task {
        void* job = nullptr;
        es_row_body body = nullptr;
        std::uint32_t count = 0;
        std::uint32_t span = 0;
        std::uint32_t ranges = 0;
        std::atomic<std::uint32_t> next{0};
        /** Guarded by the pool's mutex. */
        std::uint32_t remaining = 0;
    };

    explicit RowPool(unsigned workers) {
        threads_.reserve(workers);
        for (unsigned i = 0; i < workers; ++i) threads_.emplace_back([this] { work(); });
    }

    static unsigned workerCount() {
        if (const char* env = std::getenv("ESTELLA_AOT_WORKERS")) return static_cast<unsigned>(std::strtoul(env, nullptr, 10));
        const unsigned hw = std::thread::hardware_concurrency();
        return hw > 1 ? hw - 1 : 0;
    }

    void drain(Task& task) {
        for (;;) {
            const std::uint32_t r = task.next.fetch_add(1);
            if (r >= task.ranges) break;
            const std::uint32_t lo = r * task.span;
            const std::uint32_t hi = std::min(task.count, lo + task.span);
            task.body(task.job, lo, hi);
            std::lock_guard<std::mutex> lock(m_);
            if (--task.remaining == 0) done_.notify_all();
        }
    }

    void work() {
        std::uint64_t seen = 0;
        std::unique_lock<std::mutex> lock(m_);
        for (;;) {
            wake_.wait(lock, [&] { return stop_ || (generation_ != seen && task_ != nullptr); });
            if (stop_) return;
            seen = generation_;
            Task* task = task_;
            ++joined_;
            lock.unlock();
            drain(*task);
            lock.lock();
            if (--joined_ == 0) done_.notify_all();
        }
    }

    std::vector<std::thread> threads_;
    std::mutex m_;
    std::condition_variable wake_;
    std::condition_variable done_;
    Task* task_ = nullptr;
    std::uint64_t generation_ = 0;
    /** Workers inside the current task: the caller waits them out. */
    std::uint32_t joined_ = 0;
    bool stop_ = false;
    std::atomic<bool> busy_{false};
};

/** What a host puts in EsSysCtx::parallel. */
inline es_addr_t parallelEntry() {
    return reinterpret_cast<es_addr_t>(&RowPool::parallelFor);
}

#else

/** No threads in this build: every row loop runs as written. */
inline es_addr_t parallelEntry() { return 0; }

#endif

}  // namespace esengine::aot
