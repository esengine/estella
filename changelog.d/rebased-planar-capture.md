---
section: Fixed
commits:
  - fix(render): preserve cached planar reflections after rebasing
---
**Cached planar reflections stay aligned when the camera crosses a render-origin boundary.** On-demand and fixed-rate reflections continue sampling the original capture in the correct world coordinates until their next update.
