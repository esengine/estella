---
section: Fixed
commits:
  - fix(render): preserve perspective meshes far from the world origin
---
**Perspective cameras keep buildings and thin details visible far from the world origin.** Tilting the camera at extreme coordinates could hide an entire skyline or flatten nearby geometry. The renderer now preserves mesh detail and depth in these views, even with the floating origin turned off.
