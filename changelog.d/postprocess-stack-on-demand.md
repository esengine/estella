---
section: Fixed
commits:
  - fix(render): redraw on-demand frames after post-process edits
---
**Post-process edits redraw an idle view.** A change to the camera or screen stack requests a frame, including when a scene enables or bypasses a camera stack. A camera can also use a display LUT as its only effect.
