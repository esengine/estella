---
section: Fixed
commits:
  - fix(render): grass lit as the ground it stands on is lit right all round a planet - the Foliage shader's ground normal took the world's up, so a meadow on a planet's side was lit from the side
---
**Grass is lit as its ground anywhere on a planet.** The Foliage material's Ground Normal, which lights a meadow as one soft surface instead of a thousand dark and bright blades, turned every blade toward the world's +Y. It now turns them away from the planet's centre.
