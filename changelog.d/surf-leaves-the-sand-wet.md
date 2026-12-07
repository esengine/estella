---
section: Added
commits:
  - "feat(water): the surf leaves the ground it runs up wet, under a film that mirrors the sky until it drains"
---
**A beach is wet where the surf has just been.** The water's surface is held as high as the surf's sheet ever stands on the ground past the waterline, and each pixel there is told apart: water where the sheet covers the ground now, and where it has run back, ground left dark and under a film of water that mirrors the sky, draining as the water falls away and back with the next wave. `u_wetSand` on the Water material says how wet (1 by default, 0 for none). It needs the picture's depth, as the soft waterline does. The foam of a bore is also drawn at the surf's own size (a twentieth of a breaker's length) where the sea's ripples are larger than that.
