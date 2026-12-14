---
section: Fixed
commits:
  - "perf(render): a walking character no longer draws every shadow again each frame - a skinned mesh is a mover of its own while its joints move, so the held casters stay held; before, any skinned mesh in a scene with anything moving marked every caster changed"
---
**A walking character no longer makes every shadow be drawn again each frame.** Shadows of things that stand still are kept between frames and only what moves is drawn again, but a skinned mesh in the scene (any animated character) turned that off: while anything moved, every caster counted as changed. A skinned mesh whose joints move is now a mover of its own, drawn again each frame while everything else keeps its shadow. On the probe planet a frame's shadow collect walks 6 meshes instead of 1,089.
