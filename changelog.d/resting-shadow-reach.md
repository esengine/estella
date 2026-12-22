---
section: Changed
commits:
  - "perf(render): what a sun's shadows must reach is asked of still meshes a block at a time, and the depth grid works each corner out once"
---
**A big base under a turning camera costs the renderer half the CPU it did.** Working out how far a sun's shadow maps have to reach asked every mesh in the scene where it stands, every frame. The meshes that stand still answer a block of neighbours at a time now, and only the ones that move are asked. Taking last frame's depth into the new view, which is how meshes behind walls are left out, does a third less work too. A frame of 20,000 pieces under a sun with four shadow maps, the camera turning, took 1.6 ms of CPU to put together and now takes 0.8 ms. The picture is the same.
