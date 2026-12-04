---
section: Fixed
commits:
  - fix(terrain): prepare subdivided tiles before replacing live ground
---
**Changing the tile grid of a loaded terrain keeps the old ground usable while its replacements load.** The refresh prepares the new tiles across the full footprint of the resident ground, so a slow corner tile does not cause an early switch in the viewport or ground queries.
