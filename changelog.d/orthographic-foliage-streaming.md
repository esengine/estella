---
section: Fixed
commits:
  - fix(foliage): stream ground cells under orthographic views
---
**Procedural foliage stays visible in angled orthographic views.** When foliage streams around a camera, it follows the camera's view on the ground, so moving along the view ray at fixed zoom keeps the grass in frame.
