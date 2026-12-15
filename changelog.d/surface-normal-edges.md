---
section: Fixed
commits:
  - fix(render): reconstruct surface normals from valid viewport neighbours
---
**Wet surfaces and snow now reach the edges of the picture.** The renderer could use the same depth pixel twice at the screen boundary, leaving a dark line or a strip of bare ground. Ambient occlusion and contact shadows now use the same corrected surface normals.
