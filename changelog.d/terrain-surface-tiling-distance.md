---
section: Fixed
commits:
  - fix(terrain): retain live tiling where surface bakes disagree
---
**Distant terrain textures transition more consistently in perspective views.** Runtime surface pages blend into the live material where their baked tiling differs from what the camera should see.
