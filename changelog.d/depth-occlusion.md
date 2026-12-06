---
section: Added
commits:
  - feat(render): hide what stands behind a view's previous frames on WebGPU
  - fix(render): build the depth occlusion grid on Windows hosts
---
**3D views on WebGPU and native builds cull what their own previous frames show is hidden, with no occluder placed.** The scene's depth is reduced to a 64-texel grid of farthest depths and read back without waiting; when it lands, the occlusion cull takes it beside the declared Occluder boxes, so an object behind a wall is neither collected nor drawn. Meshes that move (a transform written in the last couple of seconds, or a skin) never hide anything this way, a grid drawn before something started to move is dropped, and near parts of a grid are used only while the camera keeps still. On by default at every level (`depthOcclusion`); WebGL2 keeps to the declared occluders, since it can only read back by waiting a GPU frame. In Bistro it cuts the draws from 1,901 to 1,389.
