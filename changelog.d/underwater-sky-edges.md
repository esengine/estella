---
section: Fixed
commits:
  - fix(render): preserve sky and surface depth in underwater fog
---
**Underwater fog keeps the edges of submerged objects clean.** Where an antialiased pixel contains both scenery and sky, the two parts now receive the water tint for their own distances.
