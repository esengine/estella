---
section: Fixed
commits:
  - fix(render): match direct mesh normals to material sampling in linear scenes
---
**Normal maps assigned directly to a mesh now light it the same way as material normal maps.** In linear scenes, older images marked as sRGB could produce dark bands and wider shadows. A sprite or colour field sharing the image keeps its original colour sampling.
