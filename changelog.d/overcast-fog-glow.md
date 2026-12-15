---
section: Fixed
commits:
  - fix(render): attenuate height fog sun glow under overcast skies
---
**Height fog follows the overcast sky.** Clouds now dim the warm glow in distant fog when it shares the procedural sky’s sun. Independently directed fog and the retained panorama keep their own lighting.
