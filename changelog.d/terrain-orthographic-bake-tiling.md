---
section: Fixed
commits:
  - fix(terrain): match baked texture tiling to orthographic views
---
**Baked terrain keeps its texture scale in orthographic views.** The bake uses the same tiling as live shading, and a view with a different projection shades the layers directly while its pages are unavailable.
