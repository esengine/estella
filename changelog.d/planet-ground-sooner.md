---
section: Fixed
commits:
  - fix(terrain): a planet's ground takes its detail in seconds, near the eye first - the paint of a coarse page read a whole tile of ground for each of its 81 points, and nothing between the roots and the finest cut was drawn while pages arrived
---
**A planet's ground is detailed in seconds after Play, and near the eye first.** On a planet painted by a generated world, the coarse pages of the ground took seconds each to make, so the ground stayed at its coarsest for minutes: grass and trees, placed on the real ground, were buried under it or floated over it, and looked as if they had not been grown. A coarse page now costs little more than a fine one, the pages round the eye are made before the far side's, and the ground is drawn at every level on the way down instead of waiting for the finest.
