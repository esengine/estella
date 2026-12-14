---
section: Fixed
commits:
  - "fix(assets): the pictures a generated world's plants draw are compressed with the meshes' - Auto compression read only scenes and prefabs, so leaves, bark and far cards named by a world's rules shipped as PNG and filled video memory uncompressed"
---
**The textures of a generated world's plants are compressed.** With texture compression on, a texture set to Auto is compressed when a mesh draws it, but only scenes and prefabs were read for that. A tree's leaves, bark and far cards, named by the plants of a world's rules (`.esworld`), shipped as PNG and sat uncompressed in video memory. They now ship as KTX2 like any texture on a mesh. A terrain layer's pictures still ship whole, as the ground reads their pixels.
