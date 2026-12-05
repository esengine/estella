---
section: Fixed
commits:
  - fix(foliage): inherit colour maps and palettes from the material
---
**Foliage keeps the colour settings authored in its material.** Component colour maps and palettes override the material while assigned. Removing an override restores the material's map or palette on the existing plants.
