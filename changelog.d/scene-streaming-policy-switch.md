---
section: Fixed
commits:
  - fix(scene): reconcile retained cells when streaming policy changes
---
**Streaming cells follow policy changes while the world is running.** Switching from sleep to unload wakes sleeping cells that are back in range and unloads retained cells that are still out of range.
