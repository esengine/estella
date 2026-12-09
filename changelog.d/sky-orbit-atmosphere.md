---
section: Fixed
commits:
  - fix(render): integrate the visible atmosphere from orbit
---
**Atmosphere retains its colour and shape from orbit.** The sky and its lighting sampler skip the vacuum, concentrate samples in the atmosphere and stop a ground-facing ray at the near surface.
