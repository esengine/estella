---
section: Fixed
commits:
  - perf(gameplay): bound sorting for limited nearest queries
---
**Fetching a few nearby entities no longer sorts every match.** `nearestEntities` and `nearestMarkers` bound the candidate list when a limit is set. Equal distances still follow world query order, and filters still see every in-range candidate.
