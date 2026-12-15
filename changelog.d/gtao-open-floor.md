---
section: Fixed
commits:
  - fix(render): keep open ground clear of GTAO self-occlusion
---
**GTAO no longer darkens open ground at shallow viewing angles or along screen edges.** The renderer ignores samples outside the frame and measures each slice against the same surface without blockers.
