---
section: Changed
commits:
  - "perf(render): a lit mesh program compiles a third faster on WebGL over Direct3D - its lights are shaded through one call instead of two, which the HLSL compiler wrote into the program twice, and the shadow tent's weights are no longer indexed in a way ANGLE has to emulate"
---
**A lit 3D scene opens faster in a browser on Windows.** Browsers on Windows draw WebGL through Direct3D, and the
first time a lit mesh program is needed the Direct3D shader compiler has to build it. That took about 3.1 s per program
on a desktop GPU, and a scene that lights itself from its sky needs two such programs before its first frame. It now
takes about 2.1 s. The sixteen scene lights and the tile-sorted lights beyond them are now shaded in one loop, so the
compiler builds the per-light code once instead of twice. The shadow filter also picks its weights without the dynamic
vector lookup that ANGLE emulates. What is drawn is unchanged, and WebGPU is not affected.
