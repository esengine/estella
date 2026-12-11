---
section: Fixed
commits:
  - fix(streaming): select chunks at rebased source positions
---
**Large worlds stream the cells under their cameras and streaming sources.** Procedural chunks, cooked world cells, and scene streaming preserve the local offsets of parented entities when render-origin rebasing is enabled.
