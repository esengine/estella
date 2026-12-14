---
section: Fixed
commits:
  - "fix(postprocess): a fused pass waits for its own shader, not for every program compiling - one program no one draws (a height fog's composite left out of the chain) never finished linking on ANGLE, so grading, highlight compression and vignette were three passes for good in an exported game"
---
**Post-processing effects that can be combined are combined in an exported game.** The pass that combines effects such as Color Grade, Highlight Compression and Vignette waited until no shader at all was compiling. A program that is compiled but never drawn (a height fog's composite left out of the chain) can stay unlinked on Windows browsers, so the effects were drawn as separate passes for as long as the game ran. The combined pass now waits only for its own shader: on the probe planet the three are one pass again. The list of programs still compiling (`renderer_getPendingProgramLabels`) now names a few of each one's uniforms, and `node tools/render-submit-cost.mjs --pending` prints it.
