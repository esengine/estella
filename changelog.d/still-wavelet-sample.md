---
section: Changed
commits:
  - perf(water): sample still wavelet headings together
---
**Still water uses less GPU time for nearshore wavelets.** When there is no transport, the shader reads all four headings from one sample.
