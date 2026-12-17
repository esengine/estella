---
section: Added
commits:
  - "feat(render): a material's vertex hook reads es_vertexToWorld, what takes its vertex into the world - on a skinned mesh its blend of bones - and on a skinned mesh it also reads the second uv and hands its colour on"
---
**A material's vertex hook works on skinned meshes.** A hook (`#pragma vertexoffset`) can read `es_vertexToWorld`: the
matrix that takes its vertex from the mesh's own space into the world, which is the vertex's blend of bones on a skinned
mesh and the placement on any other. On a skinned mesh the colour the hook leaves in `es_vertexColor` now reaches the
fragment, as it already did on an unskinned one, and `es_vertexUv1` reads the mesh's second UV set, which was zero there
because a skinned mesh reads no light bake through it. A mesh drawn through another mesh's vertices
(`Assets.borrowMesh`) is skinned when that mesh is.
