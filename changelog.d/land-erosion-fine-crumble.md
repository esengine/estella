---
section: Added
commits:
  - "feat(land): erosion that reads as made - `erode` rains on a land's own grid when `fine`, `crumble` lets loose rock fall from steep ground and gather as scree cones, and `where` lays layers, maps and tints on what erosion cut (`eroded`) and laid down (`deposited`)"
---
**Land erosion that leaves its marks for materials.** A `.esland` step `erode` with `fine: true` rains on the land's own grid, so gullies a few samples wide survive at 1025 and 2049. A new `crumble` step lets rock fall off ground steeper than an angle and pile up as scree at the foot, and the ground it moves is kept. Layers, maps and tints can be laid by `where: { eroded }` and `where: { deposited }`, which paint bare rock in the scars and scree or silt where the debris lies. `terrain_probe` reads both values.
