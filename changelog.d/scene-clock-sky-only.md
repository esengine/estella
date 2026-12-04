---
section: Fixed
commits:
  - fix(render): apply scene clock seeks to sky-only scenes
---
**Scene-clock seeks move the clouds in sky-only scenes.** The first frame at the requested time uses the wind from the resolved sky for both cloud layers, including when the seek is requested before the first frame.
