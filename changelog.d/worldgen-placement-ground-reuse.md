---
section: Changed
commits:
  - perf(worldgen): reuse ground samples while placing scenery
---
**World generation shares a ground sample between placement checks and surface alignment.** Dense vegetation and scenery take less time to plan, with authored field and zone overrides still applied.
