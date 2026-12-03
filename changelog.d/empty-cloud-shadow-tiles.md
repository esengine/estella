---
section: Changed
commits:
  - perf(render): skip cloud shadow tiles with no attenuation
---
**Sky Atmosphere skips cloud shadow tiles that would be fully lit.** Negligible cloud coverage and a low authored sun over a flat world no longer spend GPU time on an empty shadow map.
