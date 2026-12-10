---
section: Fixed
commits:
  - fix(render): respect solar disc occlusion in perspective light shafts
---
**Mountains and other silhouettes can now block screen-space light shafts at the sun.** A short ray could previously brighten the sky even when foreground geometry covered the sun. When the sun is on screen, the effect uses its visible coverage to fade the glow as it passes behind a silhouette.
