---
section: Fixed
commits:
  - fix(postprocess): the rain and snow a weather brings take their lengths in the project's units
---
**Rain and snow brought by a weather are the right size in a project that is not at 100 units a metre.** A scene with a Weather component and no Rain or Snow Cover of its own got both with their lengths written for centimetres: in a metre project the rain rings and rivulets were a hundred times too large, and shelter, puddles and drifts reached a hundred times too far.
