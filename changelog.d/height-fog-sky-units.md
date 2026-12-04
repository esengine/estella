---
section: Fixed
commits:
  - fix(render): scale sky fog distance with project units
---
**Height fog over the sky follows the project's world units.** Surface fog and sky fog now keep the same balance when a scene is built in metres or centimetres. The sky's fog and volumetric light use the same physical distance.
