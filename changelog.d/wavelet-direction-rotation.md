---
section: Changed
commits:
  - perf(water): reuse trigonometry across wavelet directions
---
**Shoreline wavelet updates use less GPU time.** Each group computes its first direction with sine and cosine and uses fixed rotations for the other three.
