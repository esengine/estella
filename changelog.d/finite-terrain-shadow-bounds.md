---
section: Fixed
commits:
  - fix(render): respect finite terrain bounds in shadow passes
---
**Finite terrain now casts shadows only from its visible surface.** Unused portions of terrain tiles at the edges of a terrain area no longer darken adjacent objects and ground.
