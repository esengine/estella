---
section: Fixed
commits:
  - fix(terrain): align regular layer displacement at large coordinates
---
**Regular terrain displacement stays aligned with its painted texture far from the world origin.** The vertex shader uses the same repeat phase as the surface shader, preserving raised details on both live and baked terrain.
