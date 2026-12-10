---
section: Fixed
commits:
  - fix(render): keep spline roads visible at orthographic zoom
---
**Landscape spline roads stay visible as an orthographic camera moves without changing zoom.** Their draw distance now uses the orthographic view scale, matching the engine's other distance-based detail controls.
