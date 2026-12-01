---
section: Fixed
commits:
  - fix(diagnostics): frame capture tells a device lost before it from one it lost
  - fix(editor): frame captures keep the realm's reason they failed
---
**A frame capture on a lost GPU device says when the device went.** A capture that finds the device already lost now says so and that the capture did not cause it; one that loses the device while it runs says that instead, both with the engine's loss report (backend, GPU, driver, the frame it happened on). The Frame Debugger panel and `capture_frame` show that reason, where a capture in the running game used to wait twenty seconds and report a frame that drew nothing.
