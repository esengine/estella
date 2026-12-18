---
section: Changed
commits:
  - "perf(render): a Model material whose detail size or wetness is zero draws with a program that leaves that part out - Rose Abbey at Low on a Mali-G51 under OpenGL ES draws 165 ms a frame instead of 184"
---
**A Model material that uses no detail layer or no wetness draws faster on small phone GPUs.** Those two parts of the Model shader were turned off by a branch when unused, but their code still sat in the program and held registers; a material whose Detail Size or Wetness is zero now draws with a program that leaves that part out, and switches back the moment it is set. On a Mali-G51 phone at Low, the Rose Abbey example draws a frame in 165 ms instead of 184 ms under OpenGL ES, with the picture unchanged.
