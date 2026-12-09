---
section: Fixed
commits:
  - fix(foliage): select one placed detail band in orthographic views
---
**Hand-placed plants use one detail representation at a time in the primary orthographic view.** Zooming selects the detailed mesh or its far proxy. A cell keeps its available representation while the other is still loading.
