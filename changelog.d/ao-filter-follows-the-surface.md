---
section: Fixed
commits:
  - "fix(render): filter ambient occlusion along the surface a pixel is on, so a floor or a wall seen at a glance carries no ripples"
---
**Ambient occlusion no longer draws ripples on a floor or streaks on a wall seen at a glance.** GTAO and SSAO take a few rotated samples a pixel and leave the noise to a blur, and the blur (and the pass that brings the half-size result up to the picture) counted a neighbour as the same surface only where its depth was within four texel widths of the pixel's own. Along the axis a slanted surface's depth runs, every neighbour is farther than that, so the blur ran one way only: streaks down a wall, ripples across a floor, strongest beside whatever cast the occlusion. A neighbour is now compared with the depth the pixel's own plane has where the neighbour is. In the render lab's room, with the same three slices of six steps, the step between neighbouring pixels on the floor beside a crate went from 0.66 to 0.15 of 255 and on the wall beside a shelf from 0.21 to 0.05.
