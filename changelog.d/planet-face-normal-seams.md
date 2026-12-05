---
section: Fixed
commits:
  - fix(terrain): preserve planet normals across cube faces
---
**Continuous slopes light consistently across planet cube faces.** The generated pages and the shader now use the same orthonormal frame for surface normals.
