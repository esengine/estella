---
section: Fixed
commits:
  - fix(render): composite height fog after the sky
---
**Height Fog now applies Sky Haze to the finished sky in either effect order.** The engine composites the sky before applying the fog, so the sun and sky receive the intended extinction.
