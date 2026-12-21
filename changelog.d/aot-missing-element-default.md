---
section: Fixed
commits:
  - "feat(aot): compiled functions ask things of the objects JS holds, and `xs[i] ?? 'none'` is no longer read as a number"
---
**`xs[i] ?? 'none'` in compiled code gives `'none'` where the element is missing.** With numbers in the array and a string for the default, it gave `NaN`. `names ?? []`, where the array is missing, no longer throws a TypeError.
