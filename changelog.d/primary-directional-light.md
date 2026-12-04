---
section: Changed
commits:
  - perf(render): share primary directional light selection
---
**Sky, fog and water reuse the frame's primary directional light.** The renderer picks the first active directional light once, so pixels can look it up directly.
