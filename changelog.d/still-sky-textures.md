---
section: Fixed
commits:
  - fix(render): bind custom sky textures when baking panoramas
---
**Textured custom skies.** Static skies now use the same textures during panorama baking as during live rendering. The sky stays live while an override loads and refreshes its panorama when the texture changes.
