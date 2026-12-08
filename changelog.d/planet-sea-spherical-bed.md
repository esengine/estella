---
section: Fixed
commits:
  - fix(render): measure planet sea beds by radial depth
---
**Planet Sea keeps its deep-water colour over objects beyond the sea sphere.** The sea uses radial depth for the tint, transparency and foam of submerged surfaces, including when viewed near the horizon or after the render origin moves.
