---
section: Fixed
commits:
  - fix(assets): preserve numeric terrain textures without importer settings
---
**Terrain shadows keep their shape when texture import settings are missing.** In linear colour projects, loading a loose scene could darken nearly the entire landscape under low sunlight. The scene loader now treats occlusion and horizon maps as data when all direct references agree. Explicit import settings still take precedence.
