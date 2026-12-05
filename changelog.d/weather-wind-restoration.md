---
section: Fixed
commits:
  - fix(weather): restore material wind settings when weather stops
---
**Sprite and foliage materials recover their wind settings when the weather ends.** The runtime multiplier is removed when its weather stops or the scene resets, and material edits made during a storm are preserved.
