---
section: Changed
commits:
  - "perf(render): a uniform set again to the value its program holds is not sent to the context - a post pass set its samplers' units every frame, 45 calls a frame on the probe planet, and every GL call costs the CPU most on a phone"
---
**A frame makes fewer WebGL calls.** A uniform set to the value its shader program already holds is no longer sent to the context again. Post-processing passes set their samplers' texture units every frame; on a planet scene that was 45 of a frame's 642 calls, and each call into WebGL costs CPU time, most of all on a phone.
