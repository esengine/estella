---
section: Fixed
commits:
  - fix(render): keep orthographic planet detail inside the clip range
---
**Orthographic views keep planet detail at a clipped limb.** Terrain detail follows the visible segment of the camera's centre ray when its first intersection with the planet lies beyond the clip planes.
