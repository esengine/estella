---
section: Fixed
commits:
  - fix(render): drive shared atmosphere from the main camera
---
**The main camera now drives scene-wide sky lighting, cloud wind, and rain.** A minimap or texture camera inside a different post-process volume keeps its own effects without changing the atmosphere of the main view.
