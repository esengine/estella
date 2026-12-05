---
section: Fixed
commits:
  - "fix(water): regenerate surface textures after GPU loss"
---
**Water uses less CPU memory for graphics recovery.** The engine recreates the packed water surface texture from its baked field after a graphics device loss, retaining the same handle for water shading and caustics.
