---
section: Fixed
commits:
  - fix(render): meter fine highlights consistently at high resolution
---
**Auto exposure stays steadier as fine highlights move across a high-resolution view.** Metering distributes its samples across finer positions on both axes, so one-pixel highlights contribute consistently in wide and tall views.
