---
section: Fixed
commits:
  - fix(preview): reject invalid output sizes before rendering
---
**Preview requests with invalid output dimensions return no image.** Mesh, material and scene previews validate integer pixel dimensions before touching the camera or render target, so a rejected request cannot return pixels from an earlier preview.
