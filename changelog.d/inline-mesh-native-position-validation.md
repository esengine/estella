---
section: Fixed
commits:
  - fix(render): enforce finite inline vertex positions in the engine
---
**Direct engine uploads preserve valid inline meshes when a new vertex position is invalid.** The engine rejects NaN and infinite positions before changing geometry or selection bounds, including through the legacy upload binding.
