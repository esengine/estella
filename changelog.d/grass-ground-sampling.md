---
section: Fixed
commits:
  - perf(foliage): share grass ground samples and textures across distance bands
---
**Grass fills in sooner as a field loads.** The near and far versions of a grass cell now sample the ground once and share one height texture. Each version keeps its own blades, and the texture stays available when one version unloads or the graphics device recovers.
