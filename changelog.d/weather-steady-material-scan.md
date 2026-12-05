---
section: Changed
commits:
  - perf(weather): skip material scans while wind is steady
---
**Steady weather does less work in scenes with many materials.** Wind updates reuse the existing material bindings until the wind or the live shader set changes, including when a material loads or is edited during a storm.
