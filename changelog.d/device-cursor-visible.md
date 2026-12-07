---
section: Added
commits:
  - "feat(device): a game can hide the system mouse pointer - Device.cursorVisible, in a browser and in the desktop native host"
---
**A game can hide the system mouse pointer.** `Device.cursorVisible(false)` hides the pointer over the game and `Device.cursorVisible(true)` shows it again, for a game that draws a pointer or a crosshair of its own; the pointer still moves and clicks, and `Device.state().cursorHidden` says which holds. `Device.capabilities().cursor` is true in a browser on a device with a mouse and in the desktop native host, and a phone or a mini-game answers `unavailable`. Until now the only way to be rid of the pointer was `Device.pointerLock`, which also takes its position away.
