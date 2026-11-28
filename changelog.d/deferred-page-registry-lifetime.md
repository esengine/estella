---
section: Fixed
commits:
  - fix(ui): retire deferred prefab pages with their world population
---
**Deferred prefab pages retire when their world population is replaced.** Reused entity handles cannot reopen old pages, and pages still fetching assets are cancelled before they can mount in the replacement registry.
