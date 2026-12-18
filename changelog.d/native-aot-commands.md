---
section: Changed
commits:
  - "feat(aot): compiled systems that despawn run compiled on Android and desktop builds too"
---
**Compiled systems that despawn entities now run compiled in Android and desktop builds, not only on the web.** A system that despawns through `Commands` used to stay interpreted in a native build: the native host removed the entity from its own engine registry but not from the game's world. The host now hands the despawns back, and the world applies them as an interpreted system's `Commands` would. In the space-shooter example 5 of its compiled systems now run compiled on Android, up from 3. A native runtime template older than this keeps such systems interpreted, as before.
