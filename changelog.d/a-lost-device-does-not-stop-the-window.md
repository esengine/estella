---
section: Fixed
commits:
  - fix(render): a lost device is rebuilt without waiting for its shaders to compile
  - test(render): a device rebuilding its shaders says how many it still waits for
---
**A scene comes back from a lost graphics process without waiting for all its shaders at once.** The engine compiled every
shader again in one go, those nothing had ever drawn with among them, and answered nothing until the last was done. The shaders
that were in use now compile in the background, each part of the scene is drawn again as its shader is ready, and the others
wait until something needs them.
