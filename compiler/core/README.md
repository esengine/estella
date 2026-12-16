# Estella compiler core

Compiles a typed subset of TypeScript to C that an engine links in or loads.
The pipeline is: TypeScript (through the real `tsc` checker) → EIR → verifier →
C, with a reference interpreter over the same EIR as the correctness oracle.

The core owns the language and no engine data. An engine hands over its facts
once, before anything is lowered:

```ts
import { installEngine, lowerProgram, builtinShapes } from '@estella/compiler-core';

installEngine(myEngineFacts);              // components, resources, ABI, exact trig
const lowered = lowerProgram(files, builtinShapes());
```

`EngineFacts` (in `src/engine.ts`) is everything the compiler asks an engine:

- `components` — each engine component's fields at the offsets its native struct puts them;
- `resources` — resource blocks, their layouts, and where a service question's bit lives;
- `abi` — the struct sizes of the system context, and the digests a loader compares;
- `exact` — the trig polynomial an interpreted and a compiled build must agree on bit for bit.

Estella installs its own facts from its SDK (`compiler/src/engineFacts.ts` in the
engine repository). This repository's tests install the small engine in
`tests/fixtureEngine.ts`.

## Tests

```sh
pnpm install
pnpm test        # needs a host C compiler; ESTELLA_NO_HOST_CC=1 declares there is none
pnpm typecheck
```

- `conformance.test.ts` — every subset feature, run by the interpreter and by node, compared;
- `subset.test.ts` — what falls outside the subset is refused with a line and a reason;
- `codegen.test.ts` — the emitted C, compiled by the host compiler, gives the same memory image as the interpreter.
