---
section: Fixed
commits:
  - fix(camera): allow segment clipping to the full depth range
  - fix(editor): clip collision outlines to the presented depth range
---
**Viewport wireframes respect the camera's far plane.** Collision rings, polygon outlines, and one-way markers no longer extend beyond the rendered depth range. SDK callers can opt into clipping both depth planes with `CameraViewAPI.clipSegment`.
