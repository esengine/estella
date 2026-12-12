---
section: Fixed
commits:
  - fix(render): preserve ridge silhouettes through ACES tone mapping
---
**Manual ACES tone mapping preserves silhouettes against bright skies.** The tone map now processes the visible portions of sky and geometry separately along antialiased edges, preserving shaded detail beside bright backgrounds.
