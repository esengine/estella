---
section: Fixed
commits:
  - fix(build): publish the current web core when Spine is disabled
---
**Web builds with Spine disabled publish the current engine.** The optional Spine setting no longer sends the web core to a different filename, where a previous build's engine could be picked up for testing or export.
