---
section: Fixed
commits:
  - "fix(app): a frame rate cap no longer holds every frame after the first where the platform clock and the animation frame clock start apart (#257)"
---
**A WeChat mini-game with a frame rate cap no longer stops on its first frame.** With **Max Frame Rate** set (`runtime.maxFrameRate`, or `App.setTargetFrameRate`), the first frame ran on the platform's clock and named the time the next one was due; every later frame is timed by the animation frame's timestamp, and on a mini-game host the two count from different moments, the time of day against the time since launch. The loop waited for a time that clock never reaches, so the game drew its cover and nothing after it, with no error. A next frame due further ahead than one interval is now taken for what it is, a change of clock, and the cadence restarts there. Reported in #257.
