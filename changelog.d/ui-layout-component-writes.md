---
section: Changed
commits:
  - perf(ui): batch layout component fields across the WASM bridge
---
**Updating many UI layout components costs less on WebAssembly.** Layout dimensions use the generated field writer, reducing the cost of sending sizes, margins and insets across the engine boundary.
