---
section: Fixed
commits:
  - fix(camera): preserve distant screen picks through inverse projection
  - fix(editor): keep distant viewport drags under the pointer
---
**Picking and dragging stay aligned with the pointer on distant cameras.** Tilted perspective views with a close near clipping plane could shift a selection or a dragged handle by several pixels. Camera rays, UI hit tests and editor drags now retain precision through inverse projection. A singular UI projection also stops accepting hits from the previous view.
