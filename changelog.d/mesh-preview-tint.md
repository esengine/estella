---
section: Fixed
commits:
  - fix(render): preserve material tint while mesh shaders compile
---
**Meshes keep their base colour while shaders compile.** The temporary preview multiplies the mesh and instance colours by the material's `u_tint` RGB. Lighting and other material effects appear when the full shader is ready.
