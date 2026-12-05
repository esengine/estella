---
section: Fixed
commits:
  - fix(render): use the correct ray origins for orthographic clouds
---
**Cloud layers stay visible where an orthographic view looks through them.** Orthographic clouds are marched from each pixel's ray origin, using the same cloud space as the shadows and fog.
