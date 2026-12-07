---
section: Changed
commits:
  - "perf(export): a WeChat package keeps its script bundle in the engine's subpackage"
---
**A WeChat package with the engine in a subpackage keeps its scripts there too.** With **Engine in a subpackage** ticked, `game-bundle.js` (the SDK and the project's scripts) is written into the engine's startup subpackage beside the binary, where it used to stay in the main package and was the largest file in it: a 3D game whose bundle is 3.3 MB had a main package of 4.4 MB against WeChat's 4 MB, and has one of 1.2 MB. The subpackage's own entry, which WeChat runs once it has loaded the subpackage, hands the bundle to the game's entry; the loading notice covers the download as before. Other mini-game hosts keep the bundle in the main package.
