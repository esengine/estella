---
section: Fixed
commits:
  - fix(playable): honor packaged render-on-demand settings
---
**Playable exports honor Render On Demand.** A playable applies the project's frame policy after warming the first scene, so a static view can idle and redraw when the game changes.
