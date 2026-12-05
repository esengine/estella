---
section: Fixed
commits:
  - fix(postprocess): place local volumes at their world position
---
**Local post-process volumes follow their parent in the game and editor.** A moving parent's child volume now affects views at its current world position.
