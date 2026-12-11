---
section: Fixed
commits:
  - fix(foliage): preserve grass placement and coverage in shadows
---
**Generated grass casts shadows from its actual blades.** Depth passes read the same root positions as the colour pass. Foliage shadows use the material's albedo coverage so its distance bands no longer hide or misplace the shadows.
