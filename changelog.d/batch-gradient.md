---
section: Fixed
commits:
  - fix(render): interpolate batch vertex colors in the working color space
---
**Vertex color gradients.** In linear projects, batched meshes now blend vertex colors in linear light, keeping the middle of a gradient from turning too dark. Gamma projects retain their existing gradients.
