---
section: Fixed
commits:
  - fix(water): keep zero-offset refraction on its original pixel
---
**Water with zero refraction offset keeps its original scene sample.** The shader projects only the optical shift, so rounding in the reconstructed scene position does not trigger refraction filtering on a straight ray.
