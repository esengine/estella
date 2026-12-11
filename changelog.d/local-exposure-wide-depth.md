---
section: Fixed
commits:
  - fix(render): keep precise scene depth through local exposure
---
**Local exposure keeps distant geometry visible.** Cameras with a wide clipping range can use local contrast adjustment and high-precision depth together, including when local exposure follows auto exposure.
