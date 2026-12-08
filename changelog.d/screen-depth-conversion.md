---
section: Fixed
commits:
  - fix(render): share scene depth conversion across reflection and contact shadows
---
**Contact shadows use more precise depth for distant surfaces.** Contact shadows and screen-space reflections use the renderer's depth conversion for each backend. The shader API generator also reads the shared depth functions used by the render passes.
