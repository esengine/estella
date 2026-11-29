---
section: Changed
commits:
  - perf(ecs): streamline ordered queries with one common tag
---
**Queries for a common tag rebuild faster.** A single positive script tag filter can scan the scene directly in entity storage order.
