---
section: Fixed
commits:
  - fix(render): apply weather to height fog sunlight once
---
**Height fog keeps better visibility in backlit mist.** Weather scales the fog's sunlight once and preserves the scene's blend of diffuse glow and volumetric light. Fog skips the volumetric light pass when Sun Glow is zero.
