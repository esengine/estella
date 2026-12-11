---
section: Fixed
commits:
  - fix(render): wake on-demand frames for queued material bakes
---
**Terrain surface bakes finish when the camera is still.** With render-on-demand enabled, queued GPU material bakes now trigger the frames needed to finish and display their results. Rendering returns to idle once the work and the configured tail frames are complete.
