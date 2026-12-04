---
section: Fixed
commits:
  - fix(render): reject dry banks in water refraction
---
**Water refraction preserves the bed beside a dry bank.** The shader checks the offset lookup against the local water surface, keeping the straight-through sample when the offset points to foreground land.
