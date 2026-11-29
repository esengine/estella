---
section: Fixed
commits:
  - fix(runtime): isolate cleanup failures when discarding prepared scenes
---
**A cleanup error from stale assets no longer blocks a scene switch.** The runtime attempts every release, logs the error, and loads the scene using the active content configuration.
