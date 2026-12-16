---
section: Changed
commits:
  - "feat(aot): a system that calls Math.sin or Math.cos compiles - every bundle of a project runs its Math.sin and Math.cos as the engine's exact ones, the editor's Play included, so the compiled and interpreted roads compute one function"
---
**`Math.sin` and `Math.cos` in a project now run as the engine's `exact.sin` and `exact.cos`, and systems that use them compile.** A system calling `Math.sin` used to stay interpreted, with a note asking for `exact.sin` instead, because the browser's answer can differ from the engine's in the last bits. Every build of the project — the editor's Play, every export — now runs the project's own `Math.sin` and `Math.cos` as the engine's versions, which are as fast in a browser, so the compiled and interpreted builds compute the same numbers. Results can differ from before in the last few bits; nothing else changes. Code outside `src/` and the engine itself still use the host's.
