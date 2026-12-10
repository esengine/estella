---
section: Fixed
commits:
  - fix(render): preserve water body fog at clipped exits
---
**Water bodies retain their fog as the camera rises toward the surface.** Rays that reach air before the near clipping plane retain the absorption they accumulated underwater, removing the bright strip that used to appear at the waterline.
