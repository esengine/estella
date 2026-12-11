---
section: Fixed
commits:
  - "fix(app): a tick runs one frame at a time - started while the loop's frame was between two of its schedules, it ran its own among them, two renderer frames were open at once and the editor driven by tools died with every system out of bounds; it now runs after the frame in flight, the loop waits for a tick in flight, and ticks asked for meanwhile are one frame"
---
**A frame asked for with `app.tick()` no longer runs inside another.** A tick started while the running loop's frame was
between two of its schedules ran its own systems among that frame's: two renderer frames were open at once and the engine's
heap was written over (seen as the editor, driven by tools while its own loop ran, failing in every system at once). A tick
now waits for the frame in flight, the loop waits for a tick in flight, and ticks asked for meanwhile come as one frame, not a
burst.
