// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
#include "PathTraffic.hpp"

#include "../core/Log.hpp"

#include <algorithm>
#include <cmath>
#include <limits>

namespace esengine::traffic {

namespace {

/// How much of the spacing two items may lack: they come at times that were rounded.
constexpr f64 SPACING_SLACK = 0.01;
/// Past these the floats of the table would start to show: items half a metre apart are an eighth of a millimetre off at 2048 m.
constexpr f64 MOST_RUN_SPACINGS = 4096.0;
constexpr f64 MOST_SECONDS = 512.0;
constexpr i64 MOST_ORDER = 1 << 20;
constexpr u32 FIRST_ROOM = 16;

}  // namespace

f64 PathTraffic::mostRun(const Path& path) {
    return std::max(path.spacing, path.stop / 1024.0) * MOST_RUN_SPACINGS;
}

f64 PathTraffic::lagOf(const Path& path) const {
    return std::clamp(path.lag - path.speed * (now_ - path.time), 0.0, path.lag);
}

f64 PathTraffic::along(const Path& path, const Item& item) const {
    const f64 queued = path.stop - static_cast<f64>(item.order - path.head) * path.spacing - lagOf(path);
    return std::min(runOf(path) - item.entered, queued);
}

void PathTraffic::settle(Path& path) {
    path.run = runOf(path);
    path.lag = lagOf(path);
    path.time = now_;
}

void PathTraffic::writePath(const Path& path) {
    const f64 whole = std::floor(path.time);
    const glm::vec4 texels[PATH_TEXELS] = {
        {static_cast<f32>(path.samplesAt), static_cast<f32>(path.samples - 1), static_cast<f32>(path.perMetre), static_cast<f32>(path.spacing)},
        {static_cast<f32>(path.speed), static_cast<f32>(path.stop), static_cast<f32>(path.head - path.orderFrom),
         static_cast<f32>(path.run - path.runFrom)},
        {static_cast<f32>(whole), static_cast<f32>(path.time - whole), static_cast<f32>(path.lag), 0.0f},
    };
    table_->texels->write(path.at, texels, PATH_TEXELS);
}

void PathTraffic::changed(u32 id, Set& set) {
    if (set.changed) return;
    set.changed = true;
    changed_.push_back(id);
}

void PathTraffic::fitBounds(RiderSet& shared) {
    shared.bounds = shared.boxes.empty() ? RiderSet::Box{} : shared.boxes.front();
    for (const RiderSet::Box& box : shared.boxes) {
        shared.bounds.lo = glm::min(shared.bounds.lo, box.lo);
        shared.bounds.hi = glm::max(shared.bounds.hi, box.hi);
    }
}

void PathTraffic::writeItem(const Path& path, const Item& item) {
    Set* set = sets_.find(item.set);
    // One that has stood in the queue for long has long passed the stop on its own way: how far does not matter, only that it has.
    const f64 entered = std::max(item.entered, runOf(path) - path.stop - mostRun(path)) - path.runFrom;
    const glm::vec4 texel(static_cast<f32>(path.at), static_cast<f32>(item.order - path.orderFrom), static_cast<f32>(entered),
                          static_cast<f32>(item.colour));
    table_->texels->write(set->shared->first + item.slot, &texel, 1);
    changed(item.set, *set);
}

void PathTraffic::recount(Path& path) {
    settle(path);
    path.runFrom = path.run;
    path.orderFrom = path.head;
    writePath(path);
    for (u32 id = path.front; id != 0;) {
        const Item& item = *items_.find(id);
        writeItem(path, item);
        id = item.behind;
    }
}

u32 PathTraffic::addPath(std::span<const f32> samples, f64 length, f64 speed, f64 spacing, f64 stop) {
    const u32 count = static_cast<u32>(samples.size() / SAMPLE_FLOATS);
    if (count < 2 || !(length > 0.0) || !std::isfinite(length) || !(speed >= 0.0) || !std::isfinite(speed)
        || !(spacing >= 0.0) || !std::isfinite(spacing)
        || !std::all_of(samples.begin(), samples.end(), [](f32 v) { return std::isfinite(v); })) {
        ES_LOG_WARN("Path traffic: a path needs two samples or more, a length above zero, and a speed and spacing of zero or more");
        return 0;
    }
    Path path;
    path.speed = speed;
    path.spacing = spacing;
    path.stop = stop >= 0.0 && stop < length ? stop : length;
    path.perMetre = static_cast<f64>(count - 1) / length;
    path.time = now_;
    path.samples = count;
    TexelMirror& texels = *table_->texels;
    if (!texels.take(PATH_TEXELS, path.at)) {
        ES_LOG_WARN("Path traffic: no room for another path");
        return 0;
    }
    if (!texels.take(count * SAMPLE_TEXELS, path.samplesAt)) {
        texels.give(path.at, PATH_TEXELS);
        ES_LOG_WARN("Path traffic: no room for a path of {} samples", count);
        return 0;
    }
    std::vector<glm::vec4> written(static_cast<usize>(count) * SAMPLE_TEXELS);
    path.lo = path.hi = glm::vec3(samples[0], samples[1], samples[2]);
    glm::vec4 last(0.0f);
    for (u32 i = 0; i < count; ++i) {
        const f32* s = samples.data() + static_cast<usize>(i) * SAMPLE_FLOATS;
        const glm::vec3 at(s[0], s[1], s[2]);
        glm::vec4 turn(s[3], s[4], s[5], s[6]);
        // Two neighbours are blended number by number, which is the short way round only from the same half of the sphere.
        if (glm::dot(turn, last) < 0.0f) turn = -turn;
        last = turn;
        path.lo = glm::min(path.lo, at);
        path.hi = glm::max(path.hi, at);
        written[static_cast<usize>(i) * SAMPLE_TEXELS] = glm::vec4(at, 0.0f);
        written[static_cast<usize>(i) * SAMPLE_TEXELS + 1] = turn;
    }
    texels.write(path.samplesAt, written.data(), static_cast<u32>(written.size()));
    writePath(path);
    const u32 at = path.at, samplesAt = path.samplesAt;
    const u32 id = paths_.add(std::move(path));
    if (id == 0) {
        texels.give(at, PATH_TEXELS);
        texels.give(samplesAt, count * SAMPLE_TEXELS);
    }
    return id;
}

void PathTraffic::removePath(u32 id) {
    Path* path = paths_.find(id);
    if (!path) return;
    for (u32 item = path->front; item != 0;) {
        Item& gone = *items_.find(item);
        const u32 next = gone.behind;
        takeFromSet(gone);
        items_.remove(item);
        item = next;
    }
    for (u32 i = 0; i < sets_.slots(); ++i) {
        const u32 setId = sets_.idAt(i);
        Set* set = sets_.find(setId);
        if (!set || set->knows.erase(id) == 0) continue;
        const usize at = static_cast<usize>(std::find(set->paths.begin(), set->paths.end(), id) - set->paths.begin());
        set->paths[at] = set->paths.back();
        set->paths.pop_back();
        set->shared->boxes[at] = set->shared->boxes.back();
        set->shared->boxes.pop_back();
        fitBounds(*set->shared);
        set->lost = true;
        changed(setId, *set);
    }
    table_->texels->give(path->at, PATH_TEXELS);
    table_->texels->give(path->samplesAt, path->samples * SAMPLE_TEXELS);
    paths_.remove(id);
}

void PathTraffic::setSpeed(u32 id, f64 speed) {
    Path* path = paths_.find(id);
    if (!path || !(speed >= 0.0) || !std::isfinite(speed) || speed == path->speed) return;
    settle(*path);
    path->speed = speed;
    writePath(*path);
}

u32 PathTraffic::countOn(u32 id) const {
    const Path* path = paths_.find(id);
    return path ? path->count : 0;
}

u32 PathTraffic::addSet(Entity entity, Shared<const RiderSet>& shared) {
    if (const auto had = set_of_.find(entity); had != set_of_.end()) dropSet(had->second);
    Set set;
    set.entity = entity;
    set.shared = makeShared<RiderSet>();
    set.shared->table = table_;
    shared = set.shared;
    const u32 id = sets_.add(std::move(set));
    if (id != 0) set_of_[entity] = id;
    return id;
}

u32 PathTraffic::countIn(u32 id) const {
    const Set* set = sets_.find(id);
    return set ? set->shared->count : 0;
}

bool PathTraffic::putInSet(Set& set, u32 id, Item& item) {
    RiderSet& shared = *set.shared;
    if (shared.count == set.capacity) {
        TexelMirror& texels = *table_->texels;
        const u32 room = std::max(set.capacity * 2, FIRST_ROOM);
        u32 at = 0;
        if (!texels.take(room, at)) return false;
        if (set.capacity != 0) {
            // Copied out first: write() is handed texels, and these are the table's own.
            const std::vector<glm::vec4> kept(texels.data() + shared.first, texels.data() + shared.first + shared.count);
            texels.write(at, kept.data(), shared.count);
            texels.give(shared.first, set.capacity);
        }
        shared.first = at;
        set.capacity = room;
    }
    item.slot = shared.count++;
    set.items.push_back(id);
    return true;
}

void PathTraffic::takeFromSet(Item& item) {
    Set* set = sets_.find(item.set);
    if (!set) return;
    RiderSet& shared = *set->shared;
    // The last one takes its place, so what is drawn stays side by side.
    const u32 last = --shared.count;
    if (item.slot != last) {
        const glm::vec4 texel = table_->texels->data()[shared.first + last];
        table_->texels->write(shared.first + item.slot, &texel, 1);
        const u32 moved = set->items[last];
        set->items[item.slot] = moved;
        items_.find(moved)->slot = item.slot;
    }
    set->items.pop_back();
    changed(item.set, *set);
}

void PathTraffic::dropSet(u32 id) {
    Set* set = sets_.find(id);
    if (!set) return;
    while (!set->items.empty()) leave(set->items.back());
    if (set->capacity != 0) table_->texels->give(set->shared->first, set->capacity);
    set_of_.erase(set->entity);
    sets_.remove(id);
}

void PathTraffic::reorder(Path& path, u32 id, i64 places) {
    const f64 run = runOf(path);
    while (id != 0) {
        Item& item = *items_.find(id);
        item.entered = std::max(item.entered, run - along(path, item));
        item.order += places;
        id = item.behind;
    }
}

u32 PathTraffic::enter(u32 pathId, u32 setId, f64 distance, u32 colour) {
    Path* path = paths_.find(pathId);
    Set* set = sets_.find(setId);
    if (!path || !set || !std::isfinite(distance)) return 0;
    distance = std::clamp(distance, 0.0, path->stop);
    const f64 apart = path->spacing * (1.0 - SPACING_SLACK);
    u32 ahead = path->back, behind = 0;
    while (ahead != 0) {
        const Item& at = *items_.find(ahead);
        if (along(*path, at) >= distance) break;
        behind = ahead;
        ahead = at.ahead;
    }
    if (ahead != 0 && along(*path, *items_.find(ahead)) - distance < apart) return 0;
    if (behind != 0 && distance - along(*path, *items_.find(behind)) < apart) return 0;

    Item item;
    item.path = pathId;
    item.set = setId;
    item.ahead = ahead;
    item.behind = behind;
    item.order = ahead != 0 ? items_.find(ahead)->order + 1 : path->head;
    item.entered = runOf(*path) - distance;
    item.colour = colour & 0xFFFFFFu;
    const u32 id = items_.add(item);
    if (id == 0) return 0;
    Item& placed = *items_.find(id);
    if (!putInSet(*set, id, placed)) {
        items_.remove(id);
        ES_LOG_WARN("Path traffic: no room for another item");
        return 0;
    }
    if (behind != 0) reorder(*path, behind, 1);
    if (ahead == 0 && path->lag > 0.0) {
        // It is the front now, and no further back than it was put.
        settle(*path);
        path->lag = std::min(path->lag, path->stop - distance);
        writePath(*path);
    }
    (ahead != 0 ? items_.find(ahead)->behind : path->front) = id;
    (behind != 0 ? items_.find(behind)->ahead : path->back) = id;
    ++path->count;
    if (set->knows.insert(pathId).second) {
        set->paths.push_back(pathId);
        set->shared->boxes.push_back({path->lo, path->hi});
        fitBounds(*set->shared);
    }
    for (u32 at = id; at != 0; at = items_.find(at)->behind) writeItem(*path, *items_.find(at));
    return id;
}

bool PathTraffic::leave(u32 id) {
    Item* found = items_.find(id);
    if (!found) return false;
    const Item item = *found;
    Path& path = *paths_.find(item.path);
    if (item.ahead != 0) {
        // The ones behind have an item fewer before them, and stay where they are until the way is free.
        if (item.behind != 0) reorder(path, item.behind, -1);
    } else if (item.behind != 0) {
        settle(path);
        ++path.head;
        path.lag += path.spacing;
        writePath(path);
    }
    (item.ahead != 0 ? items_.find(item.ahead)->behind : path.front) = item.behind;
    (item.behind != 0 ? items_.find(item.behind)->ahead : path.back) = item.ahead;
    --path.count;
    takeFromSet(*found);
    items_.remove(id);
    if (item.ahead != 0) {
        for (u32 at = item.behind; at != 0; at = items_.find(at)->behind) writeItem(path, *items_.find(at));
    }
    return true;
}

f64 PathTraffic::distanceOf(u32 id) const {
    const Item* item = items_.find(id);
    return item ? std::max(along(*paths_.find(item->path), *item), 0.0) : -1.0;
}

f64 PathTraffic::arrivalOf(u32 id) const {
    const Path* path = paths_.find(id);
    if (!path || path->front == 0) return std::numeric_limits<f64>::infinity();
    const f64 left = std::max(path->stop - (runOf(*path) - items_.find(path->front)->entered), lagOf(*path));
    return left > 0.0 ? now_ + left / path->speed : now_;
}

u32 PathTraffic::front(u32 id) const {
    const Path* path = paths_.find(id);
    return path ? path->front : 0;
}

u32 PathTraffic::behind(u32 id) const {
    const Item* item = items_.find(id);
    return item ? item->behind : 0;
}

void PathTraffic::setClock(f64 now, f64 shown) {
    if (!std::isfinite(now) || !std::isfinite(shown)) return;
    if (shown != table_->clock) {
        for (u32 i = 0; i < sets_.slots(); ++i) {
            const u32 id = sets_.idAt(i);
            if (Set* set = sets_.find(id); set && set->shared->count != 0) changed(id, *set);
        }
    }
    now_ = now;
    table_->clock = shown;
    const u32 slots = paths_.slots();
    for (u32 left = std::min(slots, slots / 128 + 1); left != 0; --left) {
        look_at_ = look_at_ + 1 < slots ? look_at_ + 1 : 0;
        Path* path = paths_.find(paths_.idAt(look_at_));
        if (!path) continue;
        if (std::abs(runOf(*path) - path->runFrom) > mostRun(*path) || path->head - path->orderFrom > MOST_ORDER) {
            recount(*path);
        } else if (path->speed > 0.0 && std::abs(now_ - path->time) > MOST_SECONDS) {
            settle(*path);
            writePath(*path);
        }
    }
}

void PathTraffic::onEntityDestroyed(Entity entity) {
    if (const auto had = set_of_.find(entity); had != set_of_.end()) dropSet(had->second);
}

void PathTraffic::onRegistryCleared() {
    items_.clear();
    paths_.clear();
    sets_.clear();
    set_of_.clear();
    changed_.clear();
    // Whoever still draws a set of the world before holds its table.
    const f64 shown = table_->clock;
    table_ = makeShared<TrafficTable>();
    table_->clock = shown;
}

}  // namespace esengine::traffic
