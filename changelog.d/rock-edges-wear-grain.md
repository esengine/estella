---
section: Changed
commits:
  - "feat(modeling): rock keeps its edges and shows its weather - an outcrop's skin is put where its faces meet, a stone is pale along its arrises and dark in its hollows, a wall's flats are one face each, and its grain says it repeats"
  - "feat(editor): a rock's grain is imported as a picture that repeats, and the rock guide says what an outcrop's edges and a stone's weathering are"
---
**Rock keeps its edges and shows its weather.** A pile, an arch, an overhang, a stack and a wall were found on a grid by a method that rounds every edge off, so stones in them looked melted beside a stone made alone. Each point of that grid is now put where the faces crossing its cell meet, on their edge or at their corner, and the skin is shaded by the angle between its faces: a ledge on a cliff and the face a boulder broke along are edges again, at the same cost. Every rock is painted by its shape: pale along its arrises, where stone rubs, and dark in its cracks, under its ledges and where one stone lies on another, which is what tells the stones of a pile apart. The grain is redrawn: laminations are strong in some beds and faint in most, cracks in bedded stone are fewer and wander, a crag and a wall carry the dark runs water leaves, and flecks are faint and each its own size. A wall's back and underside are one flat face each, a third fewer triangles. Stones joined by hand in an `organic` step come in stone's grey and with a grain.

Fixed with it: a wall or a large pile at `detail` 0 was refused, a fallen block being too small for the grid, and now leaves that block out. The grain was drawn out into stripes on WebGPU, where a picture that does not say it repeats stops at its edge; it says so now, and the two backends draw a rock alike.
