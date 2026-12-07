---
section: Fixed
commits:
  - "fix(render): a dynamic GI hit reads the face of a body it is nearer, not only the one the ray could have come in by"
---
**A dynamic GI ray that leaves a thin wall can no longer bring back the light on the wall's other side.** A hit asked the body it was on for the face the ray could have come in by. A ray leaving a wall, when the distance field says it met that wall at once (it started within the quarter cell that counts as a hit), has only the wall's far face to have come in by, and in a closed room that face is the one in the sun. Along each axis a hit now reads whichever of the body's two faces it is nearer, the one the ray came in by where that is no farther. Nothing in the shipped effect reached this (rays start high enough off their wall), but a build that started shallow rays lower put sunlight in the render lab's sealed room, 0.0006 where Blender's Cycles has none; with this it has none.
