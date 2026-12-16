---
section: Added
commits:
  - "feat(aot): a compiled system's row loop runs on the engine's threads in native builds - the compiler proves a loop's rows independent and hands it to a row pool the native host puts in the system context (EsSysCtx::parallel), whose idle workers wait rather than spin; web and wasm hosts leave it 0 and run every loop as written"
---
**Compiled systems use several CPU cores in native builds.** When a compiled system loops over a query and each entity's work only touches that entity's own components — no commands, events, random numbers or resource writes — desktop, Android and iOS builds now split the entities across the engine's worker threads once there are more than about a thousand of them. The results are exactly what one thread gives. Idle workers sleep instead of spinning. Set `ESTELLA_AOT_WORKERS` to choose the number of workers, or 0 to keep everything on one thread. Web and mini-game builds are unchanged.
