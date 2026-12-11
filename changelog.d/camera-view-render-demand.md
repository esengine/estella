---
section: Fixed
commits:
  - fix(camera): redraw changed views on demand
---
**On-demand rendering updates when the camera view changes.** Scripted zooms, pans, and changes to overlay cameras refresh the picture, and rendering returns to idle when the views settle.
