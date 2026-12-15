---
section: Fixed
commits:
  - fix(terrain): keep grass out of snow and rock transitions above the dirt line
---
**Procedural terrain no longer grows a strip of grass along snow or rock above the dirt line.** The height rule now splits the exposed soil between grass and dirt once. Terrain sampling, worker generation and GPU page baking use the same split. Existing painted weights are unchanged.
