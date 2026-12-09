---
section: Fixed
commits:
  - fix(render): scale orthographic water reflections by view size
---
**Water reflections stay aligned in orthographic views.** Moving a scene and camera together no longer changes the size of the steps used to trace reflections across the water.
