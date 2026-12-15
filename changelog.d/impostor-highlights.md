---
section: Fixed
commits:
  - fix(render): preserve impostor highlights and release unused atlases
---
**Distant objects retain their highlight colour under tone mapping.** Linear rendering uses half-float impostor atlases where supported. An object that changes appearance shows its mesh while new pictures are baking. Shared atlases are released once the last object stops using them.
