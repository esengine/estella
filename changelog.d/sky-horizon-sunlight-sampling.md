---
section: Fixed
commits:
  - fix(render): sample denser air along low sunlight rays
---
**Sky Atmosphere renders less washed-out horizons under low sun.** The sunlight calculation gives the dense lower air more samples while keeping the existing quality settings and sample counts. The cloud pass skips scattering where neither cloud layer contributes.
