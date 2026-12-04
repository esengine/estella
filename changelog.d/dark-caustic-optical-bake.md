---
section: Fixed
commits:
  - fix(water): complete dark optical bakes while caustics compile
---
**The waterline can finish preparing while the caustic shader compiles at night.** The renderer updates the optical surface and clears the caustic receiver until the sun can light the water again.
