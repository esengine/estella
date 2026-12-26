---
section: Fixed
commits:
  - fix(render): a lost device is rebuilt without waiting for its shaders to compile
---
**A large scene no longer stops the window when the graphics process ends.** Coming back, the engine compiled every shader
again in one go, those nothing had ever drawn with among them, and answered nothing until the last was done. The shaders that
were in use now compile in the background while the window goes on, each part of the scene is drawn again as its shader is
ready, and the others wait until something needs them.
