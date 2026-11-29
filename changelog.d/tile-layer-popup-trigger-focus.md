---
section: Fixed
commits:
  - fix(editor): restore popup focus using the shared portal boundary
---
**Closing the viewport's tile-layer picker from its button returns focus to that button.** Dropdowns and pickers use the same popup boundary to decide when to restore focus.
