---
section: Fixed
commits:
  - fix(terrain): fade cached terrain before displaced side projection
---
**Displaced terrain blends smoothly into its live rock layers.** The terrain fades out of the baked page before the slope starts sampling its layers from the side, keeping the rock strata aligned with the displaced surface.
