---
section: Fixed
commits:
  - fix(native): a looping host gives frame deltas in whole display frames
---
**A packaged Android game that holds 60 fps no longer judders from an uneven `Time.delta`.** Since 0.99.0 the delta was
timed as each frame's callback began, so a steady 16.6 ms display read as 8-25 ms and fixed-step games took 0 or 2
physics steps in a frame. The delta now comes out in whole display frames without drifting from real time, and iOS takes
it from the display link's timestamp.
