---
section: Fixed
commits:
  - fix(render): include submerged distance before the near clip
---
**Underwater colors retain their absorption when the near clipping plane moves.** The waterline still follows the lens, and underwater shading includes the water between the camera and the near clip. A lens dipping into the water from above measures the submerged part of the ray.
