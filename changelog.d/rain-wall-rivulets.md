---
section: Added
commits:
  - "feat(rain): water runs down the walls in rivulets"
---
**Water runs down the walls in the rain.** While rain falls, the walls it reaches carry rivulets. They are thin dark threads that wander down the wall, break into lengths sliding down with a bead at the foot of each, and catch every light as they go. Walls also get properly wet now: before, a wall counted as sheltered by its own top and barely darkened. New Rain parameters: Rivulets (default 1; 0 turns them off), Rivulet Width (8 mm), Rivulet Spacing (6 cm) and Rivulet Speed (0.15 m/s). Far walls show the rivulets' average darkening, so they don't shimmer. On an RTX 3060 at 4K they cost about 0.3 ms where walls fill half the frame.
