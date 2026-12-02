---
section: Changed
commits:
  - perf(render): allocate writable instance records in one step
---
**Mesh instance staging allocates records and returns the writable range in one step.** Meshes without active morph processing also skip initializing unused morph data during collection.
