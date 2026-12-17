// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  AOT step: a project's systems, as machine code.
 *
 * The rest of `buildScripts` hands the realm JavaScript. This hands it a module
 * of machine code for every system the subset takes (unless the project turned
 * `packaging.compileAllSystems` off), built from the C `@estella/compiler` emits.
 * A system marked `@compiled` is one the author PROMISED would compile.
 *
 * Web and minigame modules import the engine's WebAssembly memory. Native hosts
 * load the same generated C as a shared library with a system declaration table.
 *
 * Never throws. An unmarked system that will not compile stays interpreted; a
 * marked one that will not IS a failure, because that is what the marker means.
 *
 * The mode decides whether it runs at all. `dev` never compiles, because the
 * editor's preview always interprets: a machine with no emsdk builds and runs
 * every project. `release` and `ship` do compile, and there a promise the subset
 * cannot keep is an error rather than a quiet fallback — which is the difference
 * the marker exists to make.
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
  /** The system's declared name, as the schedule knows it. */
  name: string;
  /** The exported wasm symbol. */
  symbol: string;
  /** One entry per declared Query: its components, in the order it names them. */
  queries: { comp: string; mut: boolean }[][];
  /**
   * One per declared Res/ResMut, in declaration order. `mut` is what makes the
   * runtime write a mirrored resource back after the call; `fields` is present
   * for a resource the PROJECT declared, because its layout is not something
   * the engine knows — it was derived from the declaration.
   */
  resources: { name: string; mut: boolean; fields?: string[] }[];
  /** Event readers and writers, with the payload layout each one uses. */
  readers: { slot: number; event: string; fields: string[] }[];
  writers: { slot: number; event: string; fields: string[] }[];
  /**
   * Whether the body appends a command record. A road that cannot flush one to
   * the world the interpreter would have flushed it to leaves the system to the
   * interpreter, so this is what that decision is made on.
   */
  commands: boolean;
}

export interface CompiledSystemsManifest {
  /**
   * What this module baked in, so a loader can say WHICH one moved: the engine
   * it was built against, and the project's own component shapes. The fixes
   * differ — rebuild the module, or rebuild the project — so the numbers do too.
   */
  engineAbi: string;
  projectShapes: string;
  /** Digest of the system call layouts embedded in the module. A body-only edit can retain it. */
  moduleContract: string;
  systems: CompiledSystemInfo[];
  /** String literals the module stores and compares, which the runtime registers
   *  before it runs any system. Absent when the module holds none. */
  strings?: string[];
  /** The deferred calls the module records, by channel, for the runtime to make. */
  calls?: Record<string, CallSite>;
}

/**
 * Which build this is. Not a verbosity setting: it decides whether a `@compiled`
 * marker is a promise anyone is collecting on.
 */
export type BuildMode = 'dev' | 'release' | 'ship';

/** Whether this build attempts to compile systems without an explicit marker. */
export function compilesUnmarkedSystems(mode: BuildMode = 'release', compileAll = true): boolean {
  return mode !== 'dev' && compileAll;
}

/**
 * Which machine the systems are compiled FOR.
 *
 * `wasm` imports the engine's memory; `native` is a library a host loads into
 * its own process, where an address is a pointer and not an offset into one
 * block. The same C either way — the header picks the typedef.
 */
/** `linked`: C sources for a host that compiles them into the app itself (iOS),
 *  so the export needs no compiler and links nothing. */
export type CompileTarget = 'wasm' | 'native' | 'linked';

/** Everything that differs between the two, in one place rather than in ifs. */
interface TargetPlan {
  /** `sizeof(es_addr_t)` there. It rides the handshake, so an artifact built
   *  for one host is refused by the other rather than reading half a pointer. */
  readonly addressBytes: 4 | 8;
  /** What the module is called in the cache. */
  readonly module: string;
  /** Link flags, plus whatever names the exports on this target. */
  linkFlags(symbols: readonly string[]): string[];
  /** Whether the declaration table is compiled in. It is the DATA half: a wasm
   *  module must not carry it, since its data section would land at an address
   *  the engine already owns, and a library in the host's process is who does. */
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
      // No entry point and no JS glue, so the module's only import is the memory
      // it is given. An empty import section is a property of this command line
      // as much as of the C.
      ...WASM_LINK_FLAGS,
      // Its stack's limits, which the loader sets to a block of the engine's heap (sdk moduleStack.ts).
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
  /** Systems the subset refused that were NOT promised — information, not failure. */
  notes: string[];
  /** What the person should hear: systems that could have compiled ran interpreted, and why. */
  warnings?: string[];
  /**
   * `linked` only: the C the app compiles itself, by file name, and the flags
   * every one of them must be compiled with (CFLAGS is contract, not advice).
   */
  sources?: { files: Record<string, string>; flags: readonly string[] };
}



/** Every `.ts` under `src/`, which is the unit a project's program is. */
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

/** A marker anywhere in a file. Text, not a parse: this only decides whether the
 *  expensive answer is worth computing. */
const anyPromise = (files: string[]): boolean =>
  files.some((f) => readFileSync(f, 'utf8').includes('@compiled'));

/**
 * Whether this project promises any compilation at all.
 *
 * The cheap half of what {@link buildCompiledSystems} answers, exported because
 * the editor's platform catalog must say a target needs emcc BEFORE an export
 * spawns one. Both read this, so they cannot disagree about what was promised.
 */
export function promisesCompilation(root: string): boolean {
  return anyPromise(compiledSources(root));
}

/**
 * Compile the project's `@compiled` systems to `<root>/.esengine/cache/aot/`.
 *
 * The compiler is the caller's to supply, because finding it is the toolchain's
 * job and not this module's; without one a project that promised nothing still
 * builds, and one that promised something says so.
 */
export async function buildCompiledSystems(
  root: string,
  opts: {
    /** dev never compiles; release and ship require what the markers promised. */
    mode: BuildMode;
    /**
     * Also compile every system the subset takes that nobody marked (the default; the project's
     * `packaging.compileAllSystems`). One that does not lower stays interpreted, and a missing compiler is
     * a note rather than a failure, because nothing was promised for it.
     */
    compileAll?: boolean;
    /** Which machine this build is for. Absent ⇒ wasm, the road every
     *  browser and mini-game host takes. */
    target?: CompileTarget;
    /** Also link the Web systems for the shared heap alongside the ordinary fallback. */
    includeSharedMemory?: boolean;
    /** Absolute path to the compiler FOR that target — emcc for wasm, the
     *  host's own cc for native — or null when this machine has none. */
    cc: string | null;
    /** Optional process runner for hosts that supply their own toolchain environment. */
    run?: typeof runSystemCompiler;
    /**
     * Native only: the machines to build the one C for, each with its own
     * compiler and flags — a cross-compiled package carries one module per ABI.
     * Replaces `cc` and the host's link flags; an empty list means no compiler
     * here, said with `missing`.
     */
    outputs?: ReadonlyArray<{ id: string; cc: string; flags: readonly string[]; module: string }>;
    /** What to say when `outputs` is empty. */
    missing?: string;
  },
): Promise<BuildCompiledResult> {
  const target = opts.target ?? 'wasm';
  const plan = TARGETS[target];
  if (opts.mode === 'dev') {
    // Nothing is compiled and nothing is checked, so a marker costs a dev build
    // nothing at all — not a toolchain, not a second of build time, not a
    // failure on a machine that has neither.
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
    // The marker's whole point: a refusal against a promised system is an error
    // with a line, not a silent fall back to the interpreter.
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
    // Nothing to link here: the app's own build compiles these with its host.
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

  // One C, as many machines as were asked for: the host's own by default, or one
  // module per output (a cross-compiled package's ABIs), each in its own folder.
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
    // The one mapping from plans to declarations, shared with whatever else
    // installs a module it just compiled — this was a second copy of the C
    // table the artifact carries.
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
