---
section: Fixed
commits:
  - fix(render): keep blob shadows under their owners in large worlds
---
**Blob shadows stay under their owners in large worlds.** Ground sampling, height fading, and the disc position preserve the local offsets of parented objects with render-origin rebasing enabled.
