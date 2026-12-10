---
section: Fixed
commits:
  - fix(render): restore underwater compositing across the near plane
---
**Underwater fog renders consistently on WebGL and through the near clip plane.** Its sky and geometry now share the fog compositor without duplicate shader definitions. Rays leaving a standalone water volume before the near plane retain the absorption between the eye and the water surface.
