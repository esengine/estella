---
section: Fixed
commits:
  - fix(camera): measure local impulses from precise world positions
  - fix(timeline): preview local camera impulses at the drawn camera position
---
**Local camera shakes reach the right cameras in large worlds.** Gameplay and Sequencer previews preserve parent-relative positions when measuring how far an impulse travels.
