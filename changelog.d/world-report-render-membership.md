---
section: Changed
commits:
  - perf(world): batch render membership in dense residency reports
---
**Residency reports count renderable entities faster in dense worlds.** The diagnostic includes inactive entities and counts each entity once when it has several renderable components.
