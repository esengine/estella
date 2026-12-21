---
section: Added
commits:
  - "feat(lightmap): a Stationary light is baked and keeps its brightness - each surface holds where the light falls and its shadow in a channel of its own, and the draw multiplies it by the light's colour and intensity as they are; Rose Abbey's flames are baked so"
  - "feat(lightmap): a bake writes the Stationary lights a surface follows, and Mobility no longer says Stationary is lit as Realtime"
---
**A torch that flickers can be baked.** Set a light's Mobility to Stationary when it stays where it is but its brightness or colour changes: a pulse, a script, a switch. Bake Lighting then stores where the light falls and its shadow on every still surface, and while the game runs those surfaces only follow the light's current colour and brightness instead of lighting themselves. The light casts shadows on them at no cost per frame. Each surface follows up to six such lights; past that the weakest stay at the brightness they were baked at, and the bake names the mesh to split. The data goes into free room in the existing lightmap, so there is no extra texture. Two limits: a moving object casts no shadow from such a light onto a baked surface, and the surface shows no highlight from it. Scenes with Stationary lights need baking again.
