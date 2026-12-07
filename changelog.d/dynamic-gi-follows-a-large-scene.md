---
section: Fixed
commits:
  - "fix(render): dynamic GI with no cell size follows the camera at 10 cm where one field over the scene would be coarser"
---
**Dynamic GI left at its defaults no longer traces a large scene through cells wider than its walls.** With Field Cell Size at 0 the effect fitted one distance field to the whole scene, whatever its size: in a scene 36 m across that is 33 cm cells, a room's 10 cm walls and the half-metre gap beside a crate are below what it can hold, and the room came out blotched. Zero now means one field where its cells are no coarser than 10 cm (a scene up to some 12 m across at 128 cells, less at a lower quality level) and three levels following the camera at 10 cm where they would be. A scene that takes the following field holds three fields in memory where it held one. Set a size to choose it yourself.
