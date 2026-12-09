---
section: Fixed
commits:
  - fix(render): preserve local density when upsampling volumetric fog
---
**Sunlit height fog follows the local density at full resolution.** Nearby rays in thicker air no longer spill excess glow onto distant surfaces seen through thinner air.
