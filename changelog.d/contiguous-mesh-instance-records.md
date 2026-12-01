---
section: Changed
commits:
  - perf(render): keep contiguous mesh instance records in place
---
**Large groups of mesh instances need less staging work.** The renderer merges draws whose instance data is already contiguous without copying that data, reducing the CPU work and staging memory needed for repeated geometry.
