---
section: Fixed
commits:
  - fix(render): track sky lighting by atmospheric height and skip hidden clouds
---
**Sky reflections now follow altitude changes on planets with thin atmospheres.** Lighting updates account for the thickness of the air. Once the camera leaves it, the renderer skips invisible cloud layers and their panorama bake while keeping ground shadows independent.
