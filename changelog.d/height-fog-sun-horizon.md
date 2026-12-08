---
section: Fixed
commits:
  - fix(render): honor the atmospheric horizon in height fog
---
**Height Fog follows the procedural sky's sunset.** When both effects follow the scene sun, the fog loses its direct glow as the sun goes below the sky's local horizon. Its ambient tint and density still apply, and the lower horizon at high altitude keeps the glow while the sun remains visible.
