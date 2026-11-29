---
section: Fixed
commits:
  - fix(editor): invalidate prefab thumbnails when the design resolution changes
---
**Prefab thumbnails refresh when the project's design resolution changes.** The content browser drops cached prefab pictures, cancels obsolete renders, and requests new pictures for the visible tiles.
