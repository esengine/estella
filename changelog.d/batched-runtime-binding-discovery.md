---
section: Changed
commits:
  - perf(asset): share runtime binding discovery across a reload batch
---
**Batched hot reloads find live asset users in one pass.** Games read fewer components before replacing several textures or meshes together, while the replacement still checks current ownership when it binds.
