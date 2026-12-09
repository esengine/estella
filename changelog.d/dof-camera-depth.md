---
section: Fixed
commits:
  - fix(render): preserve depth of field at wide camera ranges
---
**Depth of field keeps logarithmic depth available in wide perspective views.** Manual focus and autofocus read the same precise scene depth, keeping the focal plane sharp and distant terrain and water intact.
