---
section: Fixed
commits:
  - "fix(render): GPU particles follow a rebase while the game is paused - a step with nothing to advance skipped the write that takes each particle from the render origin, so a paused game whose camera crossed a step drew its particles a step away"
---
**GPU particles stay where they are when a paused game's render origin moves.** A frame with nothing to simulate kept
the particles as last written, and they are written relative to the render origin; with the game paused (or Play
paused in the editor) and the camera moved far enough for the origin to follow, they were drawn a whole step away until
time ran again. They are rewritten for the new origin now.
