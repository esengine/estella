---
internal: The Linux desktop host is built without C++ exceptions and stopped compiling when the pipeline cache's callbacks gained a try block; no release was built from that source.
commits:
  - "fix(native): the Dawn pipeline cache's callbacks compile where the host is built without exceptions"
---
