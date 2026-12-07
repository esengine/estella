---
section: Added
commits:
  - feat(land): a worn land's valleys have floors and its own beds become its rivers - wear widens a valley by the water in it, and a stream with no place to rise makes a river of every bed
  - feat(terrain): terrain_write tells of valley floors and of rivers made from a land's own beds
---
**A worn land gets valley floors, and its rivers from its own water.** `wear` cut every valley as a V one sample wide, a river's as narrow as a brook's, and the water for the valleys it made had to be laid by hand, a `stream` at a time from a place you chose. `wear` now lets each bed wear its banks back, the more water in it the further (`floor`, 0 to 1, default 0.5; 0 is the V it was), so the larger valleys have floors. A `stream` with no `from` makes a river of every bed that gathers water past `wetter` (default 0.7), the longest `most` of them (default 8), each wider the more water it carries and running into the one it meets; `terrain_apply` gives each its water. A `stream` that ran off the edge of a land with no sea made a height that was not a number and failed the bake: it now leaves at the height it had.
