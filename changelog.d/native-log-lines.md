---
section: Fixed
commits:
  - fix(native): keep complete console and engine log lines
---
**Native diagnostic logs preserve the end of long messages.** Console messages, engine logs, and formatted benchmark results reach the boot record without the host cutting them off at 1 KiB, so structured data and long errors can be read back.
