---
section: Fixed
commits:
  - fix(render): sample sky scattering down to the geometric horizon
---
**The sky keeps its atmospheric color gradient down to the visible horizon.** At altitude, rays looking below horizontal can still pass through the atmosphere without hitting the ground. Sky rendering and baked sky lighting now use those rays, preserving the color change above the horizon.
