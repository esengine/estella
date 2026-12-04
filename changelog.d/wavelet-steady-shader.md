---
section: Changed
commits:
  - perf(water): specialize the settled wavelet shader
---
**Water spends less GPU time settling waves across large zones.** The settling shader uses distance steps and open-sea boundary values directly.
