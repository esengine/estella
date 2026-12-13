---
section: Fixed
commits:
  - "fix(sdk): a blank mini-game package carries no terrain again - the camera reached the terrain modules for its mesh re-anchoring, and the job pool and LOD distance shared a chunk with the terrain plugin, so every package took about 20 KB of terrain it never drew"
---
**A mini-game package that uses no terrain no longer carries terrain code.** About 20 KB of terrain shaders and definitions had crept back into every blank package; it is out again.
