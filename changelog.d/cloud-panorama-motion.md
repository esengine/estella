---
section: Fixed
commits:
  - fix(render): refresh baked clouds when their panorama falls behind
---
**Baked clouds stay aligned as the camera moves.** The renderer checks the view, weather and sunlight each panorama strip was baked for, and marches clouds in real time while it replaces strips that have fallen too far behind.
