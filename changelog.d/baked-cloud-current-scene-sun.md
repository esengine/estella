---
section: Fixed
commits:
  - fix(render): check baked clouds against the submitted sun
---
**Baked clouds follow abrupt scene sun changes on the first frame.** The cloud pass checks its panorama against the light submitted for the current view and draws realtime clouds while the panorama catches up.
