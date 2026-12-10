---
section: Fixed
commits:
  - fix(terrain): keep randomized layer detail at large coordinates
---
**Randomized terrain textures retain their detail far from the world origin.** The terrain's colour, relief and geometric displacement now use the same precise hexagonal sampling coordinates in both live and baked materials.
