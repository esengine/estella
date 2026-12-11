---
section: Changed
commits:
  - perf(terrain): budget uploads for asynchronous terrain pages
---
**Terrain uploads finished pages within the frame budget.** When a worker or asynchronous provider delivers several pages together, their atlas uploads can be spread across frames while existing ground stays visible.
