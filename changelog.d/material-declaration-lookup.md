---
section: Changed
commits:
  - perf(render): reuse material declaration lookups between frames
---
**Large scenes spend less CPU time looking up shader parameters on resident materials.** The renderer reuses declaration queries until the live materials or their shaders change, and terrain checks a single material directly when preparing a patch or sculpt preview.
