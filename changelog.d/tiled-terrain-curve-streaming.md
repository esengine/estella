---
section: Fixed
commits:
  - fix(terrain): load neighboring samples for streamed curves
---
**Smooth tiled terrain draws the same curves regardless of tile load order.** Fine pages load the neighboring tiles their interpolation reads. Retried and refreshed tiles also rebuild adjacent pages that use their samples.
