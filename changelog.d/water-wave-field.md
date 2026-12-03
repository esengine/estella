---
section: Changed
commits:
  - "refactor(water): lift the water mesh by a wave field baked on the GPU"
---
**The water mesh is lifted by a wave field baked on the GPU each frame.** The field is a stack of levels about the eye, each twice as coarse as the one inside it, whose texels lie on the surface mesh's own vertices: a vertex reads exactly the height `Waters.sample` gives there, so floating bodies still ride the waves they are drawn on (checked against the drawn surface on WebGL2 and WebGPU). The shading still sums the waves per pixel. The field is the one place later surface motion (dispersive ripples, waves bent round rocks, a sea from its spectrum) is written to. A device that cannot draw into a float texture sums the waves in the shader as before.
