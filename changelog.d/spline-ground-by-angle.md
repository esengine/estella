---
section: Added
commits:
  - "feat(spline): a spline ground's lip can be a top, a side and an under lip by angle"
---
**A spline ground can have a different lip on the hills, down the cliffs and under the overhangs.** On a `TerrainBand2D`, `edgeMode` By angle gives the surface up to three lips by how each part faces: a top lip where it faces up (`edge*`, grass), a side lip on a wall (`side*`, earth) and an under lip where it faces down (`under*`, rock), each with its own image, width and colour, and `flatAngle` decides where a top turns into a side. The default stays one lip all along, so existing grounds draw as they did. A new page, Ground Along a Spline, describes the component.
