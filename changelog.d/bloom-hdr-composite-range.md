---
section: Fixed
commits:
  - fix(render): keep the bloom composite within the HDR target range
---
**Intense Bloom keeps its colour through highlight compression and tone mapping.** When the original pixel and its glow exceed the HDR target's range together, the composite scales the colour as a whole so no channel overflows.
