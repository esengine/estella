---
section: Changed
commits:
  - "perf(render): at Low a height fog is drawn by the scene's own shaders instead of a full-screen pass, and marches no sun shafts - its air is worked out at the vertices, or at the pixel on a mesh whose triangles are long against it"
---
**Height fog costs almost nothing at Low.** At the Low level the fog no longer redraws the whole screen: what is drawn fogs itself. Rose Abbey on a Mali-G51 draws a frame in 97 ms instead of 132 under OpenGL ES, and in 122 instead of 154 under Vulkan, where the full-screen pass stays but does less. The fog keeps its colour, its thickness with height and its glow toward the sun; sun shafts (Volumetric Light) are left out at Low. The new quality setting Sun shafts in height fog (`fogSunShafts`) brings them back. A mesh with very long triangles, such as a ground of one quad, is fogged at each pixel and costs a little more, so a large floor cut into pieces of a few metres draws faster.
