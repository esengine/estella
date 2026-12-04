---
section: Fixed
commits:
  - fix(render): use the rendered sun for sky baking
---
**Sky lighting and baked clouds follow the rendered directional light.** Scenes over the light limit use the same sun for the visible sky, ambient lighting, reflections and cloud baking.
