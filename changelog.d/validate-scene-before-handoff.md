---
section: Fixed
commits:
  - fix(scene): reject invalid hierarchies before asset preload and handoff
---
**Invalid destination hierarchies leave the current scene running.** Authored and packaged scenes and streamed cells reject duplicate entity IDs and parent cycles before preloading the destination's assets.
