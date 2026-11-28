---
section: Fixed
commits:
  - fix(lightmap): inherit textures when a material override is missing
---
**Baked lighting keeps the parent material’s texture when an instance’s replacement is missing.** The bake and its freshness check both use the inherited texture until the replacement becomes available.
