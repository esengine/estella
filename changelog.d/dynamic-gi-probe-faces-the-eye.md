---
section: Fixed
commits:
  - "fix(render): a dynamic GI probe on a wall thinner than the field's cell is no longer turned to face out through it"
---
**Dynamic GI no longer draws a white band round a wall that is thinner than the cell of the field it is in.** A probe on an edge two walls share asks the scene's distance field which way is out, because the normal it reads there may be neither wall's. In a level whose cell is coarser than a wall is thick (a room far from the camera, or one field stretched over a large scene) the field's lowest cell can lie on either side of the wall, or its two sides average flat and leave only noise along it; the probe was then turned to face out through the wall or along it, started outside the room, and gathered the sky. The field's answer is now taken only where it rises at least half as fast as a distance does, and only when it names a way the eye could see the point from. In the render lab's window scene under one field over the whole scene (33 cm cells, 10 cm walls), a tenth of the probes on the room's surfaces started outside it; the ring round the window is gone, and the back wall reads 0.83 of Blender's Cycles.
