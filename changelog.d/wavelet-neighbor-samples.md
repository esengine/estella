---
section: Changed
commits:
  - perf(water): reuse wavelet samples across adjacent headings
---
**Water wavelets reuse adjacent amplitudes from each texture sample.** The near-water simulation reads its amplitude grid fewer times when spreading waves between headings.
