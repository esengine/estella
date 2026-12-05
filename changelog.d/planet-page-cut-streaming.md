---
section: Fixed
commits:
  - fix(terrain): keep obsolete planet pages out of the active atlas
---
**Planet streaming protects resident terrain as the camera moves.** Finished requests outside the current view's page selection leave the atlas alone, and asynchronous providers use the same request limit as workers.
