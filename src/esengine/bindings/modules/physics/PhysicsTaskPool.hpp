// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    PhysicsTaskPool.hpp
 * @brief   The worker pool Box2D solves across on a device (the web build stays serial).
 *
 * Box2D is deterministic under multithreading, so the pool does not change results.
 * Enqueue never runs a task inline: other workers spin on worker 0's sync bits. The
 * calling thread is worker 0 and drains the queue while finishing instead of blocking,
 * or a solver worker queued behind it never reaches the barrier its peers spin on.
 * Each worker index lives on exactly one thread; Box2D keys per-worker scratch by it.
 */
#pragma once

#ifndef __EMSCRIPTEN__

#include <box2d/types.h>

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <mutex>
#include <thread>
#include <vector>

namespace esengine::physics {

/** A fixed worker pool behind `b2EnqueueTaskCallback` / `b2FinishTaskCallback`; it lives as long as the world. */
class TaskPool {
public:
    /** Sized from the hardware; empty when too few cores are free, so Box2D solves inline. */
    TaskPool();
    ~TaskPool();

    TaskPool(const TaskPool&) = delete;
    TaskPool& operator=(const TaskPool&) = delete;

    /** Workers including the calling thread; 0 when the world stays single-threaded. */
    int workerCount() const { return workerCount_; }

    /** A pool with no workers leaves the definition alone. */
    void configure(b2WorldDef& def);

private:
    /** The handle a caller waits on: the slices of one enqueued task. */
    struct Group {
        std::atomic<int> pending{0};
        bool free = true;
    };

    struct Job {
        b2TaskCallback* fn = nullptr;
        int startIndex = 0;
        int endIndex = 0;
        void* taskContext = nullptr;
        Group* group = nullptr;
    };

    static void* enqueueTask(b2TaskCallback* task, int itemCount, int minRange,
                             void* taskContext, void* userContext);
    static void finishTask(void* userTask, void* userContext);

    void* submit(b2TaskCallback* task, int itemCount, int minRange, void* taskContext);
    void wait(Group* group);
    void workerLoop(uint32_t workerIndex);
    Group* acquireGroup();

    int workerCount_ = 0;
    std::vector<std::thread> threads_;
    std::deque<Job> queue_;
    // Pooled: a step enqueues about a dozen groups every frame.
    std::deque<Group> groups_;
    std::mutex mutex_;
    std::condition_variable queued_;
    bool stopping_ = false;
};

}  // namespace esengine::physics

#endif  // __EMSCRIPTEN__
