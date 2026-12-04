---
section: Changed
commits:
  - perf(water): share wavelet grid boundary checks
---
**Water spends less GPU time advancing interior wavelets.** The shader checks the full range of the samples once when every sample fits within the previous grid.
