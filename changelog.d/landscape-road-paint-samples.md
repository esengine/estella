---
section: Changed
commits:
  - perf(terrain): reuse road samples across terrain paint layers
---
**Applying landscape road paint takes less time on terrains with several materials.** Each brush shares its road queries across the paint layers while retaining their blend weights and storage slots.
