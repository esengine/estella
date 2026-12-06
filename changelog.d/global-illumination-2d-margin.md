---
section: Added
commits:
  - feat(render): the 2D global illumination gathers past the view's edges
---
**Lights just off screen still light the 2D scene.** The 2D global illumination now gathers its light a margin past the view's edges, set by the new `GlobalIllumination2D.margin` (an eighth of the view on each side by default; 0 to 1). An `Emitter2D` or a wall just out of sight lights and shades what is on screen, so a lamp's light no longer cuts off as it scrolls out of view. The gather grows with the margin: at 1920×1080 the default takes about 1.4 ms of GPU time on a desktop GPU, against 0.9 ms with a margin of 0.
