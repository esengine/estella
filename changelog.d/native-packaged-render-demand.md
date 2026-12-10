---
section: Fixed
commits:
  - fix(render): honour on-demand rendering in native packages
---
**Native exports honour the project's Render on Demand setting.** The native player skips idle draws and presents again when the scene needs a new frame. Native OpenGL ES keeps the previous screen image between draws, and the command-line screenshot requests a fresh frame.
