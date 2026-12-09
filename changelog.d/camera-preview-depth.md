---
section: Fixed
commits:
  - fix(camera): retain precise depth in offscreen color captures
  - fix(viewport): capture camera previews with precise depth
---
**The editor's camera preview keeps distant geometry visible.** Its offscreen color capture uses the same precise depth policy as an independently cleared perspective view, even with post-processing effects disabled.
