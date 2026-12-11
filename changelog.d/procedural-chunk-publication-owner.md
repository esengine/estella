---
section: Fixed
commits:
  - fix(streaming): release chunks through the layer that published them
---
**Procedural layers release the resources they published.** Changing or removing a layer now invokes the original cleanup for each published chunk, preventing old meshes and entities from remaining in the scene.
