---
section: Fixed
commits:
  - fix(render): composite overlapping depth-only cameras in linear light
---
**Translucent camera overlays preserve the colour of the scene beneath them.** When screen cameras each clear their own depth and share colour in a linear project, the display transform runs after composition. This also works for inset and split viewports.
