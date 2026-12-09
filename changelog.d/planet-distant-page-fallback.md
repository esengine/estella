---
section: Fixed
commits:
  - fix(planet): retain nearby detail while distant pages load
---
**Nearby planet terrain stays detailed while distant pages load.** The planet can draw a complete cut with shorter level-of-detail ranges while waiting for pages, so delays on the far side no longer force the ground near the camera to stay coarse.
