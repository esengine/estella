---
section: Changed
commits:
  - perf(water): share packed wavelet reflection samples
---
**Shoreline wave reflections use less GPU time.** Two adjacent reflection headings reuse a texture read when they share a packed texel.
