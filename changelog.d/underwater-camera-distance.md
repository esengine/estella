---
section: Fixed
commits:
  - fix(water): keep underwater absorption and waterlines stable far from the origin
---
**Underwater colours and the waterline stay stable far from the world origin.** A camera moving with a submerged scene could see bands of colour or a displaced waterline. Perspective and orthographic views now measure the water path and sample caustics relative to the camera.
