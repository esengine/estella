---
section: Fixed
commits:
  - fix(render): clip light shaft sampling to the visible frame
---
**Light shafts use only the visible depth along the ray toward the sun.** When the sun is just off-screen, a silhouette or gap at the frame edge no longer stretches into a false shadow or glow.
