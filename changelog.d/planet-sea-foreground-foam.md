---
section: Fixed
commits:
  - fix(render): reject foreground depth when shading planet seas
---
**Foreground silhouettes no longer leave false foam on planet seas.** Water visible through an antialiased edge ignores depth samples that belong to an object in front of the sea.
