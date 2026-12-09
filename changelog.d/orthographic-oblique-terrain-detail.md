---
section: Fixed
commits:
  - fix(terrain): anchor orthographic terrain detail to the view ray
---
**Angled orthographic views keep terrain ridges in detail as the camera moves back.** Terrain selection, morphing, and page loading use the same point on the ground under the view, so moving the camera along its viewing axis keeps the same detail at a fixed zoom.
