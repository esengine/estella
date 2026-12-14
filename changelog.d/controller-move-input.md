---
section: Added
commits:
  - feat(gameplay): share movement input across controllers and game systems
---
**Game systems can read the same movement input as first- and third-person controllers.** `controllerMoveInput` combines keyboard and virtual stick input, preserves partial deflection and respects panel focus.
