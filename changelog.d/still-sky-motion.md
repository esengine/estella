---
section: Fixed
commits:
  - perf(render): defer static sky baking while lighting changes
---
**Moving sunlight.** Static custom skies now wait for two consecutive frames with matching inputs before allocating a panorama or starting a bake. A running day cycle no longer redraws the first strip every frame. The sky stays live until the panorama is ready.
