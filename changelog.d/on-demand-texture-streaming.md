---
section: Fixed
commits:
  - fix(render): keep visible textures sharp with on-demand rendering
---
**Visible mesh textures keep their detail when an on-demand view stops drawing.** The streamer preserves the last submitted view's texture requests and wakes the renderer when one of its textures changes size.
