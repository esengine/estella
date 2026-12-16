---
section: Added
commits:
  - "feat(export): a project's own script can be the whole start screen"
  - "feat(settings): the start screen script"
---
**The start screen can be the project's own.** Name a script under Project Settings > Packaging > Start screen and it runs before the engine with the loading progress; the engine then draws nothing of its own. Web, playable and mini-game exports.

The engine's own screen no longer writes English stage labels ("Loading scripts"): it shows the logo and the bar, a mini-game shows a percentage, and words appear only when you set Loading text.
