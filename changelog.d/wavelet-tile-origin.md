---
section: Changed
commits:
  - perf(water): reuse wavelet atlas coordinates across headings
---
**Shoreline wavelet updates use less GPU time.** Propagation and diffraction reuse the atlas tile origin for each group of wave headings.
