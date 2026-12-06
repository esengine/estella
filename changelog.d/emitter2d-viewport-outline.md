---
section: Added
commits:
  - feat(viewport): outline 2D emitters and trace their shape from the sprite
---
**2D emitters show in the viewport.** An `Emitter2D` draws nothing by itself, so the editor now outlines its box in a warm colour, under its own entry in the gizmo menu. **Trace Sprite** in Details writes the sprite's silhouette into its outline, as it does for a `ShadowCaster2D`, so a lamp gives light in the shape of its art. `Emitter2D` and `GlobalIllumination2D` have their own icons.
