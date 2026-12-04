---
section: Fixed
commits:
  - "fix(export): ship WeChat the mini-game runtime built without wasm SIMD"
---
**A WeChat export runs on phones again instead of failing with `compiling function underran the stack`.** WeChat on a phone compiles wasm with an interpreter that has no SIMD opcodes, so the first call into an engine function that used one failed once a scene loaded, while the developer tool (V8) ran it. WeChat now ships the mini-game engine and side modules built without wasm SIMD, as Douyin does (`node build-tools/cli.js build -t quickgame` and the `*-quickgame` modules in a source checkout), and the EmscriptenGLX engine is built without it too. Kuaishou and Bilibili keep the build with SIMD.
