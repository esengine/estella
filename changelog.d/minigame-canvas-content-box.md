---
section: Fixed
commits:
  - "fix(input): a canvas with no window behind it has no content box"
---
**UI input works again in WeChat mini games.** Since 0.119.0 a game exported to WeChat threw `Cannot read properties of undefined (reading 'rect')` from `UIInteractionSystem` every frame: `wx.createCanvas()` returns a canvas that calls itself one and has an `ownerDocument` with no window, and the cache of its content box compared that missing window with a missing cache, found them equal and read the box of nothing. A canvas with no window now has no content box, and pointers are mapped by the device pixel ratio, as on any host that cannot measure the canvas (esengine/estella#251).
