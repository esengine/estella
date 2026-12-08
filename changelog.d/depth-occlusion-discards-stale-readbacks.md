---
section: Fixed
commits:
  - fix(render): discard depth readbacks from before occluder changes
---
**Reveal objects as soon as an occluding mesh is hidden.** A delayed depth readback from before a scene change can no longer restore the old occlusion grid and keep the newly exposed objects invisible for several frames.
