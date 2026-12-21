---
section: Changed
commits:
  - "feat(render): render-on-demand draws whenever a component, text, texture or mesh was written, so a game's own changes need no request"
---
**Drawing only changing frames now sees what a game changes.** With `renderOnDemand` on, a script that set a colour, moved an entity or played a tween had to call `RenderDemand.request()`, or the screen kept the old picture until something else woke it. A write to any engine component, a label's text, a texture (a video frame or a canvas too) or a mesh now draws by itself, and a Spine or DragonBones skeleton on screen keeps drawing. A still screen still draws nothing. A custom material that reads the clock still has to hold the frame. The setting stays off by default.
