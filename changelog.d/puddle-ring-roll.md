---
section: Fixed
commits:
  - fix(render): filter puddle rings along their radial direction
---
**Rain ripples on puddles keep their shape and brightness when the camera rolls.** At shallow viewing angles, the renderer now accounts for how much ground a pixel covers in both directions when filtering each ripple.
