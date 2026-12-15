---
section: Fixed
commits:
  - fix(render): preserve orthographic cloud ray offsets at high altitude
---
**Clouds stay visible in orthographic views far from the world origin.** The sky and volumetric fog now measure each ray’s offset directly on the camera plane, preserving height differences that could previously disappear at large coordinates.
