---
section: Fixed
commits:
  - fix(render): preserve sky coverage through light shafts
---
**Light shafts preserve fogged silhouettes through later color grading.** The effect keeps the separate contributions of the sky and distant geometry when adding scattered light, and retains those layers when the sun contributes no light.
