---
section: Fixed
commits:
  - fix(render): refresh retained sprites as their masks change
---
**Sprite masks update immediately when their draw order changes.** Cached sprites use the current view's clipping, so moving a mask above or below them no longer leaves part of the image incorrectly visible.
