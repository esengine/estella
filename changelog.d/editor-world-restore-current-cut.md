---
section: Fixed
commits:
  - fix(editor): restore world selection against the current scene cut
---
**The World panel restores cell selection after the opened scene's partition is ready.** Switching scenes no longer displays the previous scene's cells or clears a valid selection restored for the new one.
