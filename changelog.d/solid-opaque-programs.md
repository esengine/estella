---
section: Changed
commits:
  - "perf(render): an opaque draw of a material that cuts and fades nothing takes a program without the discards, and the Low level draws the depth pre-pass - a discard kept Mali's forward pixel kill off, so every layer was shaded"
---
**Opaque 3D materials draw faster on phone GPUs, and Low now draws the depth pre-pass.** A Model material's program kept the discards for a cutoff and a near fade even when the material used neither, and a discard stops a phone GPU from dropping the hidden fragments of overlapping surfaces itself (Mali's forward pixel kill), so every layer was shaded. An opaque draw of a material with no cutoff and no near fade now uses a program without them. The Low level also turns the depth pre-pass on, which a cut-out material still needs. On a Mali-G51 the Rose Abbey example went from 743 ms to 375 ms a frame at Low; the picture is unchanged.
