---
section: Changed
commits:
  - "feat(aot): compiled systems that send or read events run compiled on Android and desktop builds too"
---
**Compiled systems that send or read events now run compiled in Android and desktop builds, not only on the web.** A system with an `EventWriter` or `EventReader` stayed interpreted in a native build, because the native host had nowhere to put the events a compiled system sends or reads. It now holds them for each call: the events a system sends reach the game's event buses, including the deferred calls a system records, and a reader is given the frame's events. A native build now runs compiled every system the web build does. A native runtime template older than this keeps such systems interpreted, as before.
