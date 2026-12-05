---
section: Fixed
commits:
  - fix(render): end underwater fog where a ray leaves the water
---
**Standalone underwater volumes keep above-water scenery clearer.** Light attenuation and shafts use the submerged length of a rising view ray up to the water surface.
