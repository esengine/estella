---
section: Fixed
commits:
  - fix(render): align sky environment sampling with low sunlight
---
**Sky lighting on surfaces better matches the visible sky near sunrise and sunset.** The environment bake now samples the denser air near the ground using the sky shader's spacing, so it no longer overestimates how much low sunlight reaches it.
