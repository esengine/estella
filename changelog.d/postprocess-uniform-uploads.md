---
section: Changed
commits:
  - perf(postprocess): skip unchanged uniform buffer uploads
---
**Post-processing reuses uniform buffers whose parameters already match.** Unchanged effects submit fewer buffer uploads when the camera rebuilds its effect chain.
