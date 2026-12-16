---
section: Changed
commits:
  - "fix(ecs): a string field is pooled only for a component a compiled module queries, and the views of a pool share one getter and setter per field - Name on every entity grew a 10,000-sprite scene's JS heap by 5 MB; a view now costs about 210 bytes instead of 640 and a read-write pass is about six times faster"
---
**Script components held as rows take less memory and read faster.** The object a system gets for a number-and-boolean script component (such as `Health` or `NavAgent`) used to carry its own pair of functions per field; every such object now shares them. Measured on 10,000 entities: about 210 bytes per entity instead of 640, and reading and writing fields about six times faster.
