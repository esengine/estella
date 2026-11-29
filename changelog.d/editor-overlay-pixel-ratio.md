---
section: Changed
commits:
  - perf(viewport): read the display scale once per overlay pass
---
**Dense viewport overlays spend less CPU time preparing lines.** Wireframes and other guides read the viewport window’s display scale once per frame, so moving a viewport to another display still updates the stroke widths on the next frame.
