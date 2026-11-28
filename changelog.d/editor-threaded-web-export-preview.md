---
section: Fixed
commits:
  - fix(editor): honor threaded rendering in Web export previews
---
**Web export previews support the dedicated render thread.** The browser preview and device preview read the packaged game's rendering setting and serve the headers needed for shared memory when it is enabled.
