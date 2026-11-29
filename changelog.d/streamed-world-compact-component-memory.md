---
section: Changed
commits:
  - perf(streaming): compact single-component memory records
---
**Streamed cells allocate less while recording component state.** Entities with one tracked script component store its name directly, saving one array allocation per entity during cell loading.
