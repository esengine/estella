---
section: Changed
commits:
  - perf(render): skip redundant WebGL blend equation updates
---
**WebGL reuses the active blend equation when switching materials.** Scenes with frequent changes between normal and additive blending issue fewer graphics commands during draw submission.
