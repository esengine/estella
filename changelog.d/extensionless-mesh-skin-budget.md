---
section: Fixed
commits:
  - fix(assets): apply platform skin budgets to indexed meshes
---
**Mesh exports honor the platform bone limit for indexed assets without filename extensions.** The exporter partitions those skinned meshes just as it does `.esmesh` files, while preserving their weight precision.
