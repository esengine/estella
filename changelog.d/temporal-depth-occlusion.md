---
section: Fixed
commits:
  - fix(render): keep temporal occlusion aligned with the raster view
---
**Depth occlusion preserves thin details beside a wall when temporal anti-aliasing is active.** The renderer reprojects the saved depth from the camera sample that drew it. Very small viewports also leave clearance around depth silhouettes before treating them as occluders.
