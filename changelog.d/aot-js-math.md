---
section: Added
commits:
  - "feat(aot): a WebAssembly build may call Math.sin, hypot, pow and the rest of Math, answered by its JS"
---
**A WebAssembly build may call all of `Math`.** `Math.sin`, `cos`, `hypot`, `pow`, `x ** y`, `log` and the others whose last digits ECMAScript leaves to each JavaScript engine were refused; they are now answered by the JavaScript the module runs beside, so a compiled function gives the same number to the bit. A function that does little else stays in JavaScript, where it is as fast. A build to C still refuses them, as it has no JavaScript to ask.
