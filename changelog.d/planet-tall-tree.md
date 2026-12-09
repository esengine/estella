---
section: Fixed
commits:
  - fix(planet): render the correct faces of highly subdivided planets
---
**Large planets stay visible from orbit.** A large radius or small surface cells could make the terrain disappear or draw on the wrong cube face. Rendering now addresses the visible levels correctly even when the terrain tree needs more than sixteen levels.
