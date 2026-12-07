---
section: Fixed
commits:
  - "fix(render): weigh each dynamic GI ray by the solid angle it stands for, and ask the sun at sixteen places of a surface cache pixel"
---
**Dynamic GI no longer leaves a sunlit room a fifth too dark, with the light in the wrong places.** Its rays were drawn evenly over an octahedral map and counted alike, though a square of that map covers five times more of the sphere along a diagonal than along an axis: a ceiling straight above a patch of sun read 1.05 of the path-traced light and a wall beside it 0.6. Each ray now counts for the solid angle it stands for. And the sun was asked at the middle of each surface cache pixel, a fifth of a metre wide on a room's floor, so a patch of sun had the area of however many middles fell in it; it is asked at sixteen places now, of which only those the middle sees count, so a sealed room stays dark. Against Blender's Cycles the skylit room went from 0.78 of the light to 0.91, the same room seen with the patch off screen from 0.68 to 0.88, and a room lit by an emissive panel from 0.87 to 1.00. The surface cache traces half as many rays again under a sun, about 5% more rays a frame in all.
