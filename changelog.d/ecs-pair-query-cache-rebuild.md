---
section: Changed
commits:
  - perf(ecs): speed up two-component query cache rebuilds
---
**Queries for two script components rebuild faster after membership changes.** When no filters or inactive entities need checking, the ECS intersects the two component storages directly and preserves iteration order.
