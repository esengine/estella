---
section: Fixed
commits:
  - fix(render): respect light shaft occlusion at the frame edge
---
**Light shafts stay dimmed when terrain blocks the visible part of an edge-clipped sun.** A partially off-screen sun no longer causes a sudden bright veil over the scene as the camera turns.
