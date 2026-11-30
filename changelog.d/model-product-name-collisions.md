---
section: Fixed
commits:
  - fix(import): keep model products clear of existing assets
---
**Model imports preserve existing assets with the same filenames.** Generated meshes, materials, clips, and prefabs receive distinct paths as needed. The prefab uses those paths, and reimport keeps their UUIDs even after the original name becomes available.
