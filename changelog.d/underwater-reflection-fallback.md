---
section: Fixed
commits:
  - fix(water): preserve underwater reflections without screen tracing
---
**Water keeps its reflected colour when viewed from below on low quality.** The underside still reflects the light scattered by the water when screen-space tracing is disabled, including on minigames using the default low water settings.
