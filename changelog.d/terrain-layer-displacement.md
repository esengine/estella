---
section: Added
commits:
  - "feat(terrain): ground close to stands out of its plane by its layers' height - u_layerDisplace on Terrain Layers"
---
**Ground that stands up by its layers' height.** `u_layerRelief` gave stones and ruts their depth by moving what a pixel reads, which smears at a low angle and leaves the ground's outline flat. `u_layerDisplace` on a Terrain Layers material moves the mesh instead: each vertex rises and sinks by the height in its layers' mask, read where the layer is drawn, so paving has real grooves and an outline. It needs a mesh fine enough to show it (a Terrain's `Smooth` with a Cell Size of a few centimetres): each level of detail reads the mask at the mip its vertices are apart, so at a quarter of a metre the ground is as flat as before and coarser ground farther off settles without a seam. In a head-height view of a 64 m ground, cells of 3 cm cost 0.86 ms of GPU time against 0.42 ms at 1 m on a desktop card, with or without the displacement. Off by default; collision and what is placed on the ground keep the undisplaced height.
