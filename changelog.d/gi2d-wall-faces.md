---
section: Fixed
commits:
  - "fix(render): a 2D GI wall gives its light back only on the faces it reached - a thin wall lit from one side no longer glows on the other, and no light seeps through a thick one"
---
**A wall in 2D global illumination gives light back only on the faces the light reached.** A thin wall lit from one side
glowed on its far side too, and light seeped through a thick wall into the room behind it. Each wall now keeps which way
its light came from, and a face turned away from it gives nothing back.
