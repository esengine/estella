---
section: Fixed
commits:
  - fix(render): isolate asset preview lighting and culling
---
**Asset previews keep their own lighting and camera framing.** Main viewport lighting no longer changes mesh and material previews, and a shared viewport camera no longer makes asset or prefab previews disappear.
