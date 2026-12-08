---
section: Fixed
commits:
  - fix(render): find the best fog depth match at diagonal edges
---
**Distant ridges keep consistent fog along diagonal edges.** When multisampling leaves a partially covered pixel without scene depth, fog can use a better-matching diagonal neighbour instead of taking depth from a nearby slope of similar colour.
