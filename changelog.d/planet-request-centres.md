---
section: Changed
commits:
  - perf(planet): reuse terrain page centres while requests wait
---
**Planet terrain does less work ordering its pending pages.** Moving the camera updates request distances while reusing the centres of the pages the terrain already knows about.
