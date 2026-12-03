---
section: Fixed
commits:
  - fix(weather): share rain cover bindings across engine hosts
---
**Rain and snow particles respect roofs on native hosts that provide the cover map.** Both runtimes read the map through the shared engine interface, and stationary shelter data stays bound without rewriting it every frame.
