---
section: Fixed
commits:
  - "fix(land): a step reads where it goes from the ground as it stood before it - read sample by sample while the step raised the ground, a where by slope or height followed the order the samples were made in: dunes under gentler came out hatched diagonally across every crest, rows of stripes under a low sun, and a hill under it lost its flanks"
---
**A land step's `where` reads the ground as it was before the step.** A step whose `where` asked for a slope or a height
was masked sample by sample while it changed the ground, so a sample read the slope its neighbours had just been given.
Dunes laid only on gentle ground came out hatched diagonally across every crest, which a low sun drew as rows of stripes,
and a hill laid only on gentle ground lost its flanks. The mask is now read once, from the ground as it stood.
