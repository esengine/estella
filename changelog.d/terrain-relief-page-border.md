---
section: Fixed
commits:
  - fix(terrain): keep relief lighting samples inside their atlas page
---
**Terrain relief stays evenly lit at shallow viewing angles.** Paint and normal samples stay on their own terrain page, removing dark streaks caused by reading unrelated pages near the edges of grazing triangles.
