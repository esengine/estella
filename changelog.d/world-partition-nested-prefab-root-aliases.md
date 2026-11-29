---
section: Fixed
commits:
  - fix(world): honor nested prefab root aliases when partitioning scenes
---
**Streamed scenes honor overrides on prefab root slots in Play and exported builds.** Editing the nested root through its slot name now gives the same cell placement and streaming settings as editing it through its full prefab address.
