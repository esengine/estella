---
section: Fixed
commits:
  - fix(render): attenuate expanded lens flare ghosts
---
**A bright source at the centre of the screen no longer produces a full-frame flash when lens flare ghosts spread out.** Expanded ghosts carry less light per pixel, so they fade smoothly as dispersal approaches the setting that maps the entire ghost to the centre.
