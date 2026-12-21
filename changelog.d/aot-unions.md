---
section: Added
commits:
  - "feat(aot): compiled functions take unions, switch and object spread"
---
**Compiled TypeScript now has union types.** Objects of several types told apart by a field (`shape.kind === 'box'`), and values such as `number | string | null`, compile with the tests TypeScript narrows by: `typeof`, `in`, `Array.isArray`, `instanceof` and `===`. So do `switch`, fall-through included, and `{ ...options, size: 2 }`.
