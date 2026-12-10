---
section: Fixed
commits:
  - fix(render): preserve authored planetary fog coordinates
---
**Height fog keeps its density and sunlight boundary on large planets.** The fog uses the fractional parts of the planet radius and centre, so distant terrain keeps the intended visibility when either value sits between GPU float steps.
