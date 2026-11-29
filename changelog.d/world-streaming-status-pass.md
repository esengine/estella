---
section: Changed
commits:
  - perf(world): build streaming status in one pass
---
**Streaming diagnostics take less time on large worlds.** Status snapshots collect urgent and queued cells in the same pass as the other residency states.
