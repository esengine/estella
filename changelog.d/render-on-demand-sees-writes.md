---
section: Changed
commits:
  - "feat(render): render-on-demand draws whenever a component, text, texture or mesh was written, so a game's own changes need no request"
  - "feat(render): render-on-demand keeps drawing while a shader on screen reads the clock, and noise that only steps from frame to frame lets it rest"
---
**Drawing only changing frames now sees what a game changes.** With `renderOnDemand` on, a script that set a colour, moved an entity or played a tween had to call `RenderDemand.request()`, or the screen kept the old picture until something else woke it. A write to any engine component, a label's text, a texture (a video frame or a canvas too) or a mesh now draws by itself, and a Spine or DragonBones skeleton on screen keeps drawing. A still screen still draws nothing. A material or effect that moves by the clock keeps the screen drawing while it is on it: a shader that reads `u_time.x` counts, and `u_time.w` holds the same seconds for noise that should not. What a script draws itself with the `Draw` API still has to hold the frame. The setting stays off by default.
