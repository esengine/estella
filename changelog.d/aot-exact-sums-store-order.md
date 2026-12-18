---
section: Fixed
commits:
  - "fix(aot): compiled code rounds sums past 2^53 as JS does and stores into an array in JS order when the index pushes"
---
**Compiled code agrees with JS in two more corners.** A sum or difference of whole numbers beyond 2^53 is now rounded as JavaScript rounds it, where compiled code used to give the exact integer. An array store whose index or value changes an array, such as `a[xs.push(k) & 3] = a.length`, now evaluates the index first, as JavaScript does, where C could read the length before the push. The debug build of compiled code with reference counting also no longer gets a spurious GCC warning from its release function.
