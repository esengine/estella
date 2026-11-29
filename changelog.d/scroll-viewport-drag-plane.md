---
section: Fixed
commits:
  - fix(ui): drag scroll viewports in drawn coordinates
---
**Scroll views follow the original press and the drawn viewport.** Movement before the next frame counts toward the drag threshold, measured in framebuffer pixels. A drag on a tilted Canvas moves the content by the corresponding distance along the viewport.
