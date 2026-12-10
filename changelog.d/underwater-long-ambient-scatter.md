---
section: Fixed
commits:
  - fix(render): keep ambient underwater scattering continuous
---
**Underwater fog changes smoothly across long views.** Ambient scattering and sun shafts share a stable optical-depth calculation, removing abrupt hue bands while preserving the difference between nearby geometry and open water.
