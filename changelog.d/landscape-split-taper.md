---
section: Fixed
commits:
  - fix(terrain): preserve the road taper when splitting landscape splines
---
**Splitting a tapered landscape road preserves its width profile.** The editor outline, road mesh, and terrain grading retain the same taper after a split and when the scene is reopened.
