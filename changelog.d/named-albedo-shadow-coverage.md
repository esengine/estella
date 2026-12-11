---
section: Fixed
commits:
  - fix(render): refresh cached depth after albedo mask edits
---
**Shadows and water caustics follow edits to albedo cutouts.** Changing the pixels of an albedo mask used by a material's depth shader refreshes the cached silhouette and water receiver map.
