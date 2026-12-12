---
section: Added
commits:
  - feat(terrain): lakes on a planet - a recipe's lakes fill some of its craters toward their lowest rim, drawn on the sea's shader each as a disc on its own sphere closed in by the ground, and the world laid out on the planet keeps out of them as it does the sea, the height over the water read on islands and shores
---
**Lakes on a planet.** A planet recipe can now say `"lakes": { "chance": 0.12, "fill": 0.85 }`: that share of its craters hold water, filled most of the way from the floor to the lowest point of the rim, where it would spill. Each lake is drawn with the sea's shader as a surface on its own level, out to where the ground rises over it along every way out, so a crater on a slope does not spill water down the hill. What a WorldGen lays out on the planet keeps out of the lakes as it does the sea. Inside a lake's shore Water Depth also reads how far the ground stands over the water, so a member with a negative Water Depth keeps its trees off islands and the waterline. The lakes are worked out a few craters at a time between frames.
