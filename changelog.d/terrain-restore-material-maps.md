---
section: Fixed
commits:
  - fix(terrain): restore inherited area maps when overrides are removed
---
**Removing a terrain area-map override restores the material's map.** Colour and occlusion settings resume inheriting from the terrain material, and baked terrain updates even when the material uses the same texture over a different area.
