---
section: Changed
commits:
  - perf(render): avoid redundant texture demand work during mesh collection
---
**Collecting meshes and placements does less per-view distance and texture work.** Untextured meshes skip demand calculations, and placements without a distance limit or texture demand skip unused centre distances. Textured geometry reuses the view's projection scale and any distances already measured for placement visibility.
