---
section: Changed
commits:
  - "feat(play): lend Play the maker of a world plant's cheaper meshes, so its rocks and plants that name none draw what an export bakes"
  - "feat(worldgen): a world's plant that names no cheaper mesh gets one - Play makes it the way a model import makes its levels and an export bakes the same meshes, so a boulder six hundred metres off is no longer drawn whole"
---
**A world's plant without a `lod1Mesh` now gets cheaper meshes of its own.** Rocks and plants written straight from a mesh, as the modeling tools make them, were drawn with every triangle at every distance, in the scene and in the shadow map. They now get the levels a model import makes (about half the triangles, then a fourteenth), each kept only where it is worth a swap, taking over where the mesh covers 40% and 7% of the screen's height unless the plant sets its own `lodDistance`. Play makes them as it reads the rules and an export bakes the same meshes into the package. In the alien-planet probe this took a frame from 808,000 to 679,000 triangles with no visible change.
