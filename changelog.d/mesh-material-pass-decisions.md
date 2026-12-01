---
section: Changed
commits:
  - perf(render): reuse material pass decisions during mesh collection
---
**Meshes that share a material reuse its render-pass decisions.** Mesh collection reuses each material's depth, shadow and tip-pass decisions within a view. Material edits take effect on the next collection.
