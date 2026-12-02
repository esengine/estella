---
section: Changed
commits:
  - perf(render): index material texture overrides by sampler unit
---
**Draw submission looks up material texture overrides by sampler unit.** Materials with several texture maps do less lookup work on each draw.
