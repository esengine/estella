// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    buildCompiledSystems.ts
 * @brief   AOT step: compiles a project's systems to machine code from the C `@estella/compiler` emits.
 *
 * A system marked `@compiled` is a promise: in `release` and `ship` one that will not compile is an error, while
 * an unmarked one stays interpreted. `dev` never compiles, so a machine with no emsdk still runs every project.
 */
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
    brokenPromises, lowerProgram, verifySystem, inlineSystem, builtinShapes, packLayout, CFLAGS, WASM_LINK_FLAGS, WASM_SHARED_MEMORY_FLAGS, emitC, moduleDeclarations, nativeLinkFlags,
    type CallSite,
} from '../../../compiler/src/index';
import { AOT_SHARED_WASM, AOT_WASM, nativeAotModule } from './aotArtifacts';
import { cachedManifestPath, linkCompiledModules, type CompiledLinkJob } from './compiledBuildCache';
import type { runSystemCompiler } from './emccPath';

/** What the runtime needs in order to call one compiled system. */
export interface CompiledSystemInfo {
  name: string;
  symbol: string;
  /** One entry per declared Query: its components, in the order it names them. */
  queries: { comp: string; mut: boolean }[][];
  /**
   * One per declared Res/ResMut, in declaration order. `mut` makes the runtime write a mirrored resource back after
   * the call; `fields` is present for a project-declared resource, whose layout the engine does not know.
   */
  resources: { name: string; mut: boolean; fields?: string[] }[];
  readers: { slot: number; event: string; fields: string[] }[];
  writers: { slot: number; event: string; fields: string[] }[];
  /** Whether the body appends a command record; a host that cannot flush it to the right world interprets the system. */
  commands: boolean;
}

export interface CompiledSystemsManifest {
  /** Separate digests so a loader can say which moved, the engine or the project's shapes; the fixes differ. */
  engineAbi: string;
  projectShapes: string;
  /** Digest of the system call layouts embedded in the module. A body-only edit can retain it. */
  moduleContract: string;
  systems: CompiledSystemInfo[];
  /** String literals the module stores and compares, registered before any system runs. */
  strings?: string[];
  /** Deferred calls the module records, by channel, for the runtime to make. */
  calls?: Record<string, CallSite>;
}

/** Decides whether a `@compiled` marker is enforced, not how much is logged. */
export type BuildMode = 'dev' | 'release' | 'ship';

export function compilesUnmarkedSystems(mode: BuildMode = 'release', compileAll = true): boolean {
  return mode !== 'dev' && compileAll;
}

/**
 * Which machine the systems are compiled for. `wasm` imports the engine's memory; `native` is a library loaded
 * into the host's process, where an address is a pointer; `linked` is C sources the app compiles itself (iOS).
 * The same C either way: the header picks the typedef.
 */
export type CompileTarget = 'wasm' | 'native' | 'linked';

interface TargetPlan {
  /** `sizeof(es_addr_t)`. It rides the handshake, so an artifact built for one host is refused by the other. */
  readonly addressBytes: 4 | 8;
  readonly module: string;
  linkFlags(symbols: readonly string[]): string[];
  /** Whether the declaration table (data) is compiled in. A wasm module must not carry it: its data section
   *  would land at an address the engine already owns. */
  readonly compilesDecls: boolean;
  /** What to say when this machine has no compiler for it. */
  readonly missing: string;
}

/** What a packaged config names as the module when it is linked into the app. */
export const LINKED_AOT_MODULE = '@linked';

const TARGETS: Record<CompileTarget, TargetPlan> = {
  wasm: {
    addressBytes: 4,
    module: AOT_WASM,
    linkFlags: (symbols) => [
      // No entry point and no JS glue, so the module's only import is the memory it is given.
      ...WASM_LINK_FLAGS,
      // The loader sets the stack limits to a block of the engine's heap (sdk moduleStack.ts).
      `-sEXPORTED_FUNCTIONS=${[...new Set([...symbols, 'emscripten_stack_set_limits'])].map((s) => `_${s}`).join(',')}`,
    ],
    compilesDecls: false,
    missing: 'there is no emcc — install the emscripten toolchain and point EMSDK'
      + ' at it (in this repo: `pnpm emsdk:setup`)',
  },
  native: {
    addressBytes: 8,
    module: nativeAotModule(),
    linkFlags: () => [...nativeLinkFlags()],
    compilesDecls: true,
    missing: 'this machine has no C compiler — install clang or gcc and put it on PATH',
  },
  linked: {
    addressBytes: 8,
    module: LINKED_AOT_MODULE,
    linkFlags: () => [],
    compilesDecls: true,
    missing: '',
  },
};


export interface BuildCompiledResult {
  ok: boolean;
  /** Absolute module path, valid across exports until cache cleanup. Null when no module was built. */
  modulePath: string | null;
  /** Each requested variant by id. The default is also available at `modulePath`. */
  modules?: Record<string, string>;
  manifest: CompiledSystemsManifest | null;
  errors: string[];
  /** Systems the subset refused that were not promised: information, not failure. */
  notes: string[];
  /** Systems that could have compiled but ran interpreted, and why. */
  warnings?: string[];
  /** `linked` only: the C the app compiles itself, by file name, and the flags each must be compiled with. */
  sources?: { files: Record<string, string>; flags: readonly string[] };
}



/** The project's sources the compiler reads: `.ts` under `src/`. */
export function compiledSources(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      const p = path.join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) out.push(p);
    }
  };
  walk(path.join(root, 'src'));
  return out;
}

/** A text search, not a parse: it only decides whether the expensive answer is worth computing. */
const anyPromise = (files: string[]): boolean =>
  files.some((f) => readFileSync(f, 'utf8').includes('@compiled'));

/**
 * Whether this project marks any system `@compiled`. The platform catalog reads it to say a target needs emcc
 * before an export runs.
 */
export function promisesCompilation(root: string): boolean {
  return anyPromise(compiledSources(root));
}

/**
 * Compile the project's systems to `<root>/.esengine/cache/aot/`. Never throws. The caller supplies the compiler;
 * without one, a project that marked nothing still builds and one that did fails.
 */
export async function buildCompiledSystems(
  root: string,
  opts: {
    mode: BuildMode;
    /**
     * Also compile unmarked systems (default; `packaging.compileAllSystems`). One that does not lower stays
     * interpreted, and a missing compiler is a warning rather than a failure.
     */
    compileAll?: boolean;
    /** Default wasm, for browsers and mini-game hosts. */
    target?: CompileTarget;
    /** Also link the Web systems for the shared heap alongside the ordinary fallback. */
    includeSharedMemory?: boolean;
    /** Absolute path to the compiler for that target (emcc for wasm, the host's cc for native), or null. */
    cc: string | null;
    run?: typeof runSystemCompiler;
    /**
     * Native only: one module per ABI, each with its own compiler and flags. Replaces `cc` and the host's link
     * flags; an empty list means no compiler here, reported with `missing`.
     */
    outputs?: ReadonlyArray<{ id: string; cc: string; flags: readonly string[]; module: string }>;
    missing?: string;
  },
): Promise<BuildCompiledResult> {
  const target = opts.target ?? 'wasm';
  const plan = TARGETS[target];
  if (opts.mode === 'dev') {
    // Nothing is compiled or checked, so a marker costs a dev build no toolchain and no time.
    return { ok: true, modulePath: null, manifest: null, errors: [], notes: [] };
  }
  const files = compiledSources(root);
  if (files.length === 0) {
    return { ok: true, modulePath: null, manifest: null, errors: [], notes: [] };
  }
  const compileAll = compilesUnmarkedSystems(opts.mode, opts.compileAll);
  // Only marked systems, and none marked: there is nothing to decide, so no TypeScript Program is paid for.
  if (!compileAll && !anyPromise(files)) {
    return { ok: true, modulePath: null, manifest: null, errors: [], notes: [] };
  }

  let lowered;
  try {
    // Rooted at the project, as projectSourcesPlugin names the same resources.
    lowered = lowerProgram(files, builtinShapes(), { root });
  } catch (err) {
    return { ok: false, modulePath: null, manifest: null, notes: [], errors: [String(err)] };
  }

  const broken = brokenPromises(lowered);
  if (broken.length > 0) {
    return {
      ok: false,
      modulePath: null,
      manifest: null,
      notes: [],
      errors: broken.map((d) => `${d.file}:${d.line}: ${d.system ?? ''} is @compiled but ${d.message}`),
    };
  }

  const promised = new Set(lowered.required);
  const notes = lowered.diagnostics
    .filter((d) => d.severity === 'note' && d.system)
    .map((d) => `${d.system}: ${d.message}`);
  const marked = lowered.module.systems.filter((s) => promised.has(s.name));
  // A promised system the verifier refuses fails the build; an unpromised one stays interpreted, said in a note.
  const bad = marked.flatMap((s) => verifySystem(s, lowered.module.comps, lowered.module.fns));
  if (bad.length > 0) {
    return {
      ok: false, modulePath: null, manifest: null, notes,
      errors: bad.map((e) => `${e.system}: ${e.message}`),
    };
  }
  const unmarked = compileAll ? lowered.module.systems.filter((s) => !promised.has(s.name)) : [];
  const verified = unmarked.filter((s) => {
    const errors = verifySystem(s, lowered.module.comps, lowered.module.fns);
    notes.push(...errors.map((e) => `${e.system}: ${e.message}`));
    return errors.length === 0;
  });
  const chosen = [...marked, ...verified];
  if (chosen.length === 0) {
    return { ok: true, modulePath: null, manifest: null, errors: [], notes };
  }

  if (target !== 'linked' && (opts.outputs ? opts.outputs.length === 0 : !opts.cc)) {
    const missing = opts.outputs ? opts.missing ?? plan.missing : plan.missing;
    if (marked.length === 0) {
      // Nothing was promised: the systems that could compile run interpreted, and the build says how to compile them.
      const warning = `${chosen.length} system(s) could run compiled, but ${missing}; they run interpreted`;
      return { ok: true, modulePath: null, manifest: null, errors: [], notes, warnings: [warning] };
    }
    return {
      ok: false, modulePath: null, manifest: null, notes,
      errors: [`${marked.length} system(s) are marked @compiled but ${missing}, or remove the marker`],
    };
  }

  const layout = packLayout(lowered.module.comps);
  const inlined = chosen.map((s) => inlineSystem(s, lowered.module.fns));
  const c = emitC(lowered.module, layout, inlined, plan.addressBytes);

  const generated: Record<string, string> = {
    'estella_abi.h': c.header, 'estella_offsets.h': c.offsets, 'systems.c': c.source,
  };
  if (plan.compilesDecls) generated['systems_decl.c'] = c.decls;

  if (target === 'linked') {
    const manifest: CompiledSystemsManifest = {
      engineAbi: c.handshake.engineAbi,
      projectShapes: c.handshake.projectShapes,
      moduleContract: c.handshake.moduleContract,
      systems: moduleDeclarations(lowered.module, inlined),
      ...(c.strings.length > 0 ? { strings: [...c.strings] } : {}),
      ...(c.calls.length > 0 ? { calls: Object.fromEntries(c.calls.map((s) => [s.name, s])) } : {}),
    };
    return {
      ok: true, modulePath: null, manifest, errors: [], notes,
      sources: { files: { ...generated, 'systems_link.c': c.link }, flags: CFLAGS },
    };
  }

  // Each output (a cross-compiled ABI) links into its own folder.
  const jobs: CompiledLinkJob[] = opts.outputs
    ? opts.outputs.map(o => ({ ...o, directory: o.id }))
    : [{ id: plan.module, cc: opts.cc!, flags: plan.linkFlags(c.symbols), module: plan.module }];
  if (opts.includeSharedMemory && target === 'wasm' && !opts.outputs) {
    const standard = jobs[0];
    jobs.push({
      id: AOT_SHARED_WASM, cc: standard.cc, flags: [...standard.flags, ...WASM_SHARED_MEMORY_FLAGS],
      module: AOT_SHARED_WASM,
    });
  }
  const manifest: CompiledSystemsManifest = {
    engineAbi: c.handshake.engineAbi,
    projectShapes: c.handshake.projectShapes,
    moduleContract: c.handshake.moduleContract,
    systems: moduleDeclarations(lowered.module, inlined),
    ...(c.strings.length > 0 ? { strings: [...c.strings] } : {}),
    ...(c.calls.length > 0 ? { calls: Object.fromEntries(c.calls.map((s) => [s.name, s])) } : {}),
  };
  try {
    const modules = await linkCompiledModules(root, generated, `${JSON.stringify(manifest, null, 2)}\n`, jobs, opts.run);
    const modulePath = modules[jobs[0].id]!;
    const namedOutputs = opts.outputs !== undefined || jobs.length > 1;
    return { ok: true, modulePath, ...(namedOutputs ? { modules } : {}), manifest, errors: [], notes };
  } catch (err) {
    return { ok: false, modulePath: null, manifest: null, notes, errors: [err instanceof Error ? err.message : String(err)] };
  }
}

/** Read the last successfully published manifest, including projects with a legacy flat cache. */
export function readCompiledManifest(root: string): CompiledSystemsManifest | null {
  const at = cachedManifestPath(root);
  if (!existsSync(at)) return null;
  return JSON.parse(readFileSync(at, 'utf8')) as CompiledSystemsManifest;
}
