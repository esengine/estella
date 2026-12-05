---
section: Fixed
commits:
  - fix(render): keep clock-driven height fog tied to scene sunlight
---
**Height fog no longer flashes brighter when a clock-driven scene sun drops out.** The fog uses the scene light while it follows that light, and scenes without a directional light use the clock's own sun angle.
