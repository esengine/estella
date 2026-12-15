---
section: Fixed
commits:
  - fix(render): follow the surface depth slope at wall and floor junctions
---
**Snow now reaches the foot of a wall and puddle ripples stay on the ground as the camera rolls.** When neighbouring depths disagree, the renderer checks which side continues the surface through the pixel. Ambient occlusion and contact shadows use the same normal reconstruction.
