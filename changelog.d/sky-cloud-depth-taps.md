---
section: Changed
commits:
  - perf(render): skip cloud depth taps on fully covered pixels
---
**Sky Atmosphere spends less time reading depth in the cloud pass.** Live and baked clouds now read neighbouring depth samples only where partially covered geometry can reveal the sky. The cloud passes and the final sky composite share the same edge rule.
