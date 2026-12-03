---
section: Fixed
commits:
  - fix(render): align depth samples between volumetric fog passes
---
**Volumetric fog preserves thin edges when it renders below screen resolution.** The fog pass and its composite now round depth coordinates the same way, keeping the sampled light attached to the surface that produced it.
