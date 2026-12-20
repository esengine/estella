---
section: Fixed
commits:
  - "fix(editor): the window no longer keeps a timing entry for every frame and, in a development build, for every React commit - hours of use filled its memory until it crashed"
---
**The editor window's memory no longer grows with every frame it draws.** The editor timed its work each frame and never let go of the browser's record of it, so a window left open for hours held more and more. A development build grew far faster, because React records every redraw of a panel with the values that changed: a window left open for about eight and a half hours reached 12 GB and crashed with exit code 5. Both records are now released as soon as they are made, and the profiler shows the same figures as before.
