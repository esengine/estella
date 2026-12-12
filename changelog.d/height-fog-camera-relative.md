---
section: Fixed
commits:
  - fix(render): keep height fog smooth far from the world origin
---
**Height fog now fades smoothly far from the world origin.** With the camera high above the origin, fog could form visible bands across the sky and distant scenery. Moving far along the ground could also leave stripes on nearby surfaces. Both perspective and orthographic views now calculate the fog path relative to the camera.
