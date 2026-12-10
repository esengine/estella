---
section: Fixed
commits:
  - fix(terrain): preserve flat terrain texture repeats far from the origin
---
**Repeating textures retain their detail on flat terrain placed far from the world origin.** Live shading and virtual texture bakes share the same near and wide repeat phases, so regular tiles keep their world-space alignment at large coordinates.
