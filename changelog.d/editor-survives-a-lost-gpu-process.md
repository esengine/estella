---
section: Fixed
commits:
  - fix(editor): a lost graphics process stops Play and says why, and the view comes back after more than one
  - fix(render): a device lost between two Plays reaches the engine, and a lost WebGPU device is replaced however long that takes
---
**When the graphics process ends, the editor stops Play, says why and draws again.** Play used to go on running with nothing
to draw on, still reporting 60 fps, and after a second loss the view stayed blank until the editor was started again. Now
Play ends as failed with the reason, the view is rebuilt every time, and if no graphics can be had at all a notice offers to
restart the editor. `capture_viewport` says that the device is lost instead of returning an empty picture, and
`main-errors.log` records what ended the process and what the engine says of the device it lost. When the editor window
itself dies again within 15 seconds of being reloaded, the editor offers to restart, and one driven over MCP with nobody at
it ends so that it is started afresh.
