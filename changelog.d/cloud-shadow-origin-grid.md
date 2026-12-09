---
section: Fixed
commits:
  - fix(render): keep recentered cloud shadows on the world grid
---
**Cloud shadows keep their pattern when the camera moves the render origin.** The replacement atlas snaps to the same world-space texel grid as the current one, preventing a visible jump in stationary weather when the new atlas takes over.
