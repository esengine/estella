---
section: Fixed
commits:
  - fix(render): preserve ridge silhouettes through AgX
---
**AgX preserves shaded silhouettes against bright skies.** AgX and manual ACES now share the same coverage and colour-space handling, so the sky and geometry contribute their independently tone-mapped colours at antialiased edges.
