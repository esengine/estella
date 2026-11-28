---
section: Fixed
commits:
  - fix(world): cancel obsolete cell preparation before it blocks other loads
---
**Moving away from a cell releases its ongoing preparation.** With the standard scene loader, the next requested cell can begin preparing while the previous file read is still outstanding. A host that completes the old request releases its assets before that cell can prepare again.
