---
section: Fixed
commits:
  - "fix(play): Play starts rendering by the package's quality settings, through the step every host runs"
  - "fix(play): Play warms shaders and draws on demand by the project's quality settings, as the build does"
---
**Play honours Draw only changing frames and Prewarm shaders, as the build does.** With draw-on-demand on, a game that changed things without asking for a frame kept animating in Play and froze in the build; with shader prewarm on, Play opened filling in while the build opened complete. Play now starts rendering through the same step as every exported build.
