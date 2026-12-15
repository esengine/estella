---
section: Fixed
commits:
  - fix(camera): align split view rendering with picking and shared pixel edges
---
**Split-screen cameras now draw where picking expects them.** Vertical insets use the same bottom-left viewport origin in play and preview. Adjacent fractional views share a pixel boundary on odd-sized surfaces, so a translucent layer no longer blends twice along the seam. If you mirrored a viewport to compensate for the previous placement, restore the intended vertical position with `y = 1 - y - height`.
