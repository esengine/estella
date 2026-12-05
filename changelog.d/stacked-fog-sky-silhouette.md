---
section: Fixed
commits:
  - fix(render): preserve sky and surface layers across stacked fog
---
**Local-light volumetric fog preserves antialiased sky silhouettes.** Consecutive Height Fog and local-light fog effects keep the sky and the surface separate in either effect order.
