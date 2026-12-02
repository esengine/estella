---
section: Changed
commits:
  - perf(water): prepare surface textures within the frame budget
---
**Large water zones spend less time uploading their first surface.** Water bakes now prepare the texture bytes over several frames before the new field reaches the renderer. The same zone data still supplies the visible surface and water queries.
