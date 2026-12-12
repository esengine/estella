---
section: Fixed
commits:
  - perf(render): skip unused stock mesh colour programs when materials supply their own
---
**Meshes with their own materials spend less time compiling shaders on first use.** Preparing or drawing a terrain or model used to compile the standard mesh colour shader even when the material supplied its own. Estella now prepares the standard shader when a mesh needs it, including when a material cannot supply a mesh program. Shadow passes still prepare their depth shaders.
