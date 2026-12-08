---
section: Fixed
commits:
  - fix(terrain): preserve near relief with virtual textures
---
**Virtual-textured ground keeps near-camera parallax detail.** The live layers supply view-dependent relief where it is visible. Beyond that range the terrain blends into its baked surface.
