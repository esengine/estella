---
section: Changed
commits:
  - perf(render): reuse unrotated soft shadow tap radii
---
**Soft 3D shadows take less GPU time to find blockers on WebGL and WeChat Mini Game.** The shader gets each tap's radius from the original spiral and uses it to calculate the depth bias.
