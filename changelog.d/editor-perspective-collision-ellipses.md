---
section: Changed
commits:
  - perf(editor): draw complete perspective collision circles as ellipses
---
**Circular collision overlays draw faster in perspective views.** Fully visible outlines use compact, exact ellipse paths. Outlines that cross the near plane still use the clipped portion of their world-space rim.
