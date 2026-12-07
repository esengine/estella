---
section: Fixed
commits:
  - "fix(render): a box's distance in the dynamic GI is its own, so a room keeps its walls beside a far larger box"
---
**Dynamic GI no longer swells a room's walls and blackens its crates when the scene also holds something far larger.** A built-in cube's distance field was sampled at a sixtieth of the LARGEST cube's side and grown by half of that to stay a body, and its surface cache pixels were a twentieth of that side. Beside a 36 m sky panel that made every wall 70 cm thick, a window 60 cm narrower, a crate 30 cm fatter a side, every ray's start half a metre off its surface, and a wall's card three pixels by two. A box's distance is now the box's own, exact; a level of the scene's field grows only what is thinner than its own cell, by half a cell; a ray starts a cell of its level off its surface; a hit reads the card face nearest it and not every face within reach; and the boxes of a scene share 4096 card pixels at one pixel size found from the total. In the render lab's window scene, with the field following the camera at a 10 cm cell, the room's regions went from 0.00 to 2.15 of Blender's Cycles to 0.60 to 0.82.
