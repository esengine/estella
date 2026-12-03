---
section: Changed
commits:
  - perf(material): pack uniform values once per update
---
**Updates to shared materials spend less CPU time preparing uniforms.** Each edit packs its value once and reuses it for the instances that inherit it. Immediate draws use the same numeric packing.
