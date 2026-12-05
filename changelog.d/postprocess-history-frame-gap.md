---
section: Fixed
commits:
  - fix(render): discard post-process history after a view gap
---
**Auto exposure measures the current scene on the first frame after a camera is reactivated.** Temporal post-processing discards its previous samples when its camera or pass skips a rendered frame.
