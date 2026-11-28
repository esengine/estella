---
section: Fixed
commits:
  - fix(world): use Play prefab sources for far proxies
---
**Streamed prefabs keep their distant geometry in Play.** Far proxy preparation uses the same prefab reader as partitioning, including captured preview documents and assets resolved by the runtime.
