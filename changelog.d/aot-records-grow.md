---
section: Fixed
commits:
  - "fix(aot): compiled systems no longer drop commands or events past a fixed limit"
---
**Compiled systems no longer drop commands or events past a fixed limit.** A compiled system could hand over at most 256 commands (such as despawns) and a few hundred values of events in one frame; anything past that was silently lost, where the interpreted system kept them all. Now the buffers grow as needed, on the web and in Android and desktop builds, and start at a size matched to the number of entities the system walks. Compiled modules must be rebuilt for this version of the engine, and an older module is refused rather than run.
