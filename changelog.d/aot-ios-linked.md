---
section: Added
commits:
  - "feat(aot): an iOS export compiles its systems into the app - the export writes their C, with a link unit that registers the module at load, into the Xcode project, and the host opens it by name instead of loading a file"
---
**iOS games run their compiled systems as machine code.** iOS does not let an app load code it did not ship inside itself, so until now every system in an iOS export was interpreted — on a host with no JIT, where compiling pays the most. An iOS export now writes the systems' C into a `Systems/` folder of the Xcode project, and Xcode compiles them into the app with the rest of it. The exporting machine needs no compiler of its own, so a Windows machine can still produce the project; building it needs macOS with Xcode, as before.
