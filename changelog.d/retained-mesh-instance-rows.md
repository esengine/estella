---
section: Changed
commits:
  - perf(render): retain unchanged mesh instance rows
---
**Large visible mesh instance groups spend less time staging data.** The renderer reuses complete rows of unchanged instance records and skips those rows in transfers to the GPU, reducing work when scenes are still or when separate groups move.
