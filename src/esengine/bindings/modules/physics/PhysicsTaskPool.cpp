// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "./PhysicsTaskPool.hpp"

#ifndef __EMSCRIPTEN__

#include <algorithm>

namespace esengine::physics {
namespace {

/// Headroom for the game/render thread and the OS.
constexpr int kReservedCores = 2;
/// Past a handful of workers the sync bits cost more than the split saves, and a
/// phone's remaining cores are the small ones.
constexpr int kMaxWorkers = 4;

}  // namespace

TaskPool::TaskPool() {
    const int cores = static_cast<int>(std::thread::hardware_concurrency());
    workerCount_ = std::clamp(cores - kReservedCores, 0, kMaxWorkers);
    if (workerCount_ < 2) {
        // One worker is the serial solver plus bookkeeping.
        workerCount_ = 0;
        return;
    }

    // Worker 0 is whoever steps the world; the pool owns indices 1..n-1.
    threads_.reserve(static_cast<size_t>(workerCount_ - 1));
    for (int i = 1; i < workerCount_; i++) {
        threads_.emplace_back([this, i] { workerLoop(static_cast<uint32_t>(i)); });
    }
}

TaskPool::~TaskPool() {
    {
        std::lock_guard<std::mutex> lock(mutex_);
        stopping_ = true;
    }
    queued_.notify_all();
    for (auto& thread : threads_) {
        if (thread.joinable()) thread.join();
    }
}

void TaskPool::configure(b2WorldDef& def) {
    if (workerCount_ == 0) return;
    def.workerCount = workerCount_;
    def.enqueueTask = &TaskPool::enqueueTask;
    def.finishTask = &TaskPool::finishTask;
    def.userTaskContext = this;
}

TaskPool::Group* TaskPool::acquireGroup() {
    for (auto& group : groups_) {
        if (group.free) {
            group.free = false;
            group.pending.store(0, std::memory_order_relaxed);
            return &group;
        }
    }
    // A deque keeps Groups addressable; jobs hold them by pointer.
    groups_.emplace_back();
    groups_.back().free = false;
    return &groups_.back();
}

void* TaskPool::submit(b2TaskCallback* task, int itemCount, int minRange, void* taskContext) {
    if (itemCount <= 0) return nullptr;

    // Box2D asks that no slice be smaller than minRange.
    const int maxSlices = std::max(1, itemCount / std::max(1, minRange));
    const int slices = std::clamp(maxSlices, 1, workerCount_);

    Group* group = nullptr;
    {
        std::lock_guard<std::mutex> lock(mutex_);
        group = acquireGroup();
        group->pending.store(slices, std::memory_order_relaxed);

        const int base = itemCount / slices;
        const int remainder = itemCount % slices;
        int start = 0;
        for (int i = 0; i < slices; i++) {
            const int size = base + (i < remainder ? 1 : 0);
            queue_.push_back(Job{task, start, start + size, taskContext, group});
            start += size;
        }
    }
    if (slices == 1) queued_.notify_one();
    else queued_.notify_all();
    return group;
}

void TaskPool::wait(Group* group) {
    // Worker 0 drains the queue instead of blocking (see the header).
    while (group->pending.load(std::memory_order_acquire) != 0) {
        Job job;
        {
            std::lock_guard<std::mutex> lock(mutex_);
            if (!queue_.empty()) {
                job = queue_.front();
                queue_.pop_front();
            }
        }
        if (!job.fn) {
            // The remaining slices are running on pool threads.
            std::this_thread::yield();
            continue;
        }
        job.fn(job.startIndex, job.endIndex, 0u, job.taskContext);
        job.group->pending.fetch_sub(1, std::memory_order_acq_rel);
    }
    std::lock_guard<std::mutex> lock(mutex_);
    group->free = true;
}

void TaskPool::workerLoop(uint32_t workerIndex) {
    while (true) {
        Job job;
        {
            std::unique_lock<std::mutex> lock(mutex_);
            queued_.wait(lock, [this] { return stopping_ || !queue_.empty(); });
            if (stopping_ && queue_.empty()) return;
            job = queue_.front();
            queue_.pop_front();
        }
        job.fn(job.startIndex, job.endIndex, workerIndex, job.taskContext);
        job.group->pending.fetch_sub(1, std::memory_order_acq_rel);
    }
}

void* TaskPool::enqueueTask(b2TaskCallback* task, int itemCount, int minRange,
                            void* taskContext, void* userContext) {
    return static_cast<TaskPool*>(userContext)->submit(task, itemCount, minRange, taskContext);
}

void TaskPool::finishTask(void* userTask, void* userContext) {
    if (!userTask) return;
    static_cast<TaskPool*>(userContext)->wait(static_cast<Group*>(userTask));
}

}  // namespace esengine::physics

#endif  // __EMSCRIPTEN__
