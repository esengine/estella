---
section: Fixed
commits:
  - fix(render): composite translucent impostors without applying opacity twice
---
**Translucent objects keep their brightness when switching to distant impostors.** The renderer now accounts for the opacity already baked into the atlas. Objects with different opacity modes or back-face culling settings no longer share the same pictures.
