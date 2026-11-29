---
section: Changed
commits:
  - perf(ecs): skip redundant script membership checks during query rebuilds
---
**ECS queries rebuild faster after component membership changes.** When a script component supplies the candidate entities, the query checks only the remaining requirements, preserving result order and filters.
