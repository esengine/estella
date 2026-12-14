---
section: Fixed
commits:
  - fix(input): preserve touch order and gesture identity across reused ids
---
**Fast taps and swipes survive a reused touch ID.** HUD controls, gesture callbacks and the touch accessors now retain earlier contacts when a phone reuses an ID in one frame. Swipes use the final release position. Pass the press from `getTouchesStarted()` to `getTouch(id, press)` to capture only that contact.
