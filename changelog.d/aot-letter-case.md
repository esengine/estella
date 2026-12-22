---
section: Added
commits:
  - "feat(aot): compiled functions may call toUpperCase and toLowerCase"
---
**Compiled functions may call `toUpperCase` and `toLowerCase`.** They answer as JavaScript does for every letter, those that become several (`ß` is `SS`) and the sigma that ends a word included. `toLocaleUpperCase` and `toLocaleLowerCase` stay in JavaScript, as they depend on the language of whoever runs them.
