---
section: Fixed
commits:
  - "fix(aot): an object or a string read out of a Map or a Set stays valid when the variable holding the collection is given another one"
---
**Compiled code no longer reads freed memory after a `Map` or `Set` variable is reassigned.** An object or a string read out of a collection could be freed while still in use if the variable was then given a new collection, so the code read wrong values.
