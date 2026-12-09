---
section: Added
commits:
  - "feat(render): side-on 2D water - a Water 2D sprite material with a moving surface, the scene behind bent, tinted by depth and mirrored near the surface, and a Water2D component whose surface ripples where a RigidBody2D crosses it or a script asks"
---
**Side-on 2D water.** A sprite drawn with the new **Water 2D** material is a body of water seen from the side: its top
edge is a moving surface, and below it the scene behind is bent, tinted deeper with depth and mirrored near the surface,
under a foam line. A `Water2D` component on the same entity makes the surface ripple where a `RigidBody2D` crosses it,
as high as it was fast, and `Water2DSplashes` lets a script start a ripple. Materials that read the picture behind them
(this one, Distortion) now work in a scene with no post-processing effects too: while one is loaded, each frame is drawn
through the chain to take that copy, where before they drew a plain tint or nothing.
