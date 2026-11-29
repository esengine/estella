---
section: Fixed
commits:
  - fix(ui): start drags from the captured press position
---
**Fast drags keep the original press target and position.** Movement before the next frame counts toward the drag threshold, even when the pointer has already crossed another draggable control.
