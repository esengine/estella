// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  extractSchemas.ts
 * @brief Reads a project's own component schemas and registered actions for the editor and cooker.
 *
 * Bundles the declaration entry with the SDK inlined and runs it in a fresh `AppContext`, with no
 * wasm: systems are only queued. The fresh context keeps the SDK's own components out of the result.
 */
import type { Plugin } from 'esbuild';
import { loadEsbuild } from '../bundle/esbuildRuntime';
import { esengineAlias } from '../bundle/esengineResolve';
import { officialPackagesPlugin } from '../bundle/officialPackages';
import { resolveInside } from '../fs/pathSandbox';
import type { FieldMeta } from 'esengine';
import { DEFAULT_SCRIPTS } from './format';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** Local, gitignored cache inside the project (next to workspace.json). */
const CACHE_DIR = '.esengine/cache';
const OUTPUT = 'schemas.json';

/**
 * Where the bare `esengine` specifier resolves from when no `sdkDir` is given:
 * esbuild walks up to `pipeline/node_modules/esengine` wherever the project lives.
 * Packaged, this file is inside app.asar, which esbuild cannot read, so the app
 * passes `sdkDir`. Never use it as the entry's `resolveDir`.
 */
const ANCHOR_DIR = path.dirname(fileURLToPath(import.meta.url));

/** The serialized field schema of one project component. */
export interface ComponentSchema {
  name: string;
  /** True for `defineTag` components (no data fields). */
  isTag: boolean;
  /** Default field values — the inspector infers controls from these. */
  default: Record<string, unknown>;
  /** Field keys whose value is an {r,g,b,a} color (render as a color picker). */
  colorKeys: string[];
  /** Asset-reference field metadata (e.g. textures). */
  assetFields: unknown[];
  /** Spine field metadata, when present. */
  spineFields?: unknown;
  /** Field keys that hold an Entity handle. */
  entityFields: string[];
  /** Keyframeable field paths (Sequencer tracks). */
  animatableFields: string[];
  /** Per-field editor metadata, keyed by field name. */
  fields?: Record<string, SerializedFieldMeta>;
  /** Fields the game writes and a scene never authors. */
  readonlyFields?: string[];
  /** Runtime-only fields a scene does not keep. */
  transientFields?: string[];
  /** Fields whose `default` is a length at the reference scale (100 units a metre), scaled to the project's units where used. */
  worldUnitFields?: string[];
}

/** One field's editor metadata: the SDK's FieldMeta with every key, so keys added later are never dropped. */
export type SerializedFieldMeta = FieldMeta;

/**
 * A project-registered action as the editor's palettes need it. The editor realm
 * never runs project code, so this artifact is how a game's `registerAction` reaches
 * a dropdown.
 */
export interface ProjectActionSchema {
  name: string;
  /** Declared parameters, verbatim from the registry (see sdk registry.ts). */
  params?: unknown[];
  /** Declared outputs — what a script-graph node wires OFF this name. */
  outputs?: unknown[];
  /** True when it changes nothing: a value node, not a statement. */
  pure?: boolean;
  /** Separator of the canonical string form, when not the default ':'. */
  separator?: string;
}

/** The whole artifact: what the editor knows about a project's declarations. */
export interface SchemasArtifact {
  components: ComponentSchema[];
  actions: ProjectActionSchema[];
  conditions: string[];
}

export interface ExtractSchemasResult {
  ok: boolean;
  /** Absolute path to schemas.json when the caller asked to write it. */
  outputPath: string | null;
  /** The extracted component schemas (also written to outputPath). */
  schemas: ComponentSchema[];
  /** The project's own registered actions / conditions (same artifact). */
  actions: ProjectActionSchema[];
  conditions: string[];
  errors: string[];
  warnings: string[];
}

/**
 * Resolve every `esengine` import from {@link ANCHOR_DIR} instead of the importer's
 * location. One path guarantees a single SDK instance, so the registry the entry
 * reads is the one the project wrote.
 */
function esengineAnchor(): Plugin {
  return {
    name: 'esengine-anchor',
    setup(b) {
      b.onResolve({ filter: /^esengine($|\/)/ }, async (args) => {
        if (args.pluginData === 'anchored') return undefined; // fall through to default resolver
        const r = await b.resolve(args.path, {
          kind: 'import-statement',
          resolveDir: ANCHOR_DIR,
          pluginData: 'anchored',
        });
        if (r.errors.length) return { errors: r.errors };
        return { path: r.path, external: r.external };
      });
    },
  };
}

function writeSchemas(root: string, artifact: SchemasArtifact): string {
  const outputPath = path.join(root, CACHE_DIR, OUTPUT);
  mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, JSON.stringify(artifact, null, 2) + '\n');
  return outputPath;
}

const EMPTY: SchemasArtifact = { components: [], actions: [], conditions: [] };

/**
 * Extract the project's schemas from `<root>/<entry>` (default `src/components.ts`),
 * writing the cache unless `writeCache` is false. A missing entry is an error only
 * when `required`; otherwise the result is empty. Pass `sdkDir` whenever a
 * real-filesystem SDK dist is known: a packaged app cannot walk up from {@link ANCHOR_DIR}.
 */
export async function extractProjectSchemas(
  root: string,
  opts: { entry?: string; required?: boolean; sdkDir?: string; packagesDir: string; writeCache?: boolean },
): Promise<ExtractSchemasResult> {
  const entryPath = opts.entry ?? DEFAULT_SCRIPTS.register;
  let declPath: string;
  try { declPath = resolveInside(root, entryPath, 'project root'); }
  catch (error) {
    return { ok: false, outputPath: null, schemas: [], actions: [], conditions: [], errors: [String(error)], warnings: [] };
  }
  const output = (artifact: SchemasArtifact): string | null => opts.writeCache === false ? null : writeSchemas(root, artifact);
  if (!existsSync(declPath)) {
    if (opts.required) {
      return {
        ok: false, outputPath: null, schemas: [], actions: [], conditions: [],
        errors: [`declaration entry not found: ${declPath}`], warnings: [],
      };
    }
    return { ok: true, outputPath: output(EMPTY), schemas: [], actions: [], conditions: [], errors: [], warnings: [] };
  }

  // The fresh context is installed before any project code; the declaration runs in a dynamic import inside
  // __extract(), relative to the project root (esbuild refuses imports from a directory it cannot see). The
  // action registry is diffed around the import so only the project's own names are reported.
  const declSpecifier = `./${path.relative(root, declPath).split(path.sep).join('/')}`;
  const entry =
    `import { AppContext, setDefaultContext, getUserComponents, aiRegistry } from 'esengine';\n` +
    `setDefaultContext(new AppContext());\n` +
    `export async function __extract() {\n` +
    `  const before = new Set(aiRegistry.actionNames());\n` +
    `  const beforeConds = new Set(aiRegistry.conditionNames());\n` +
    `  await import(${JSON.stringify(declSpecifier)});\n` +
    `  const actions = aiRegistry.actionNames().filter((n) => !before.has(n)).map((name) => ({\n` +
    `    name,\n` +
    `    params: aiRegistry.getActionParams(name),\n` +
    `    outputs: aiRegistry.getActionOutputs(name),\n` +
    `    pure: aiRegistry.isActionPure(name),\n` +
    `    separator: aiRegistry.getActionSeparator(name),\n` +
    `  }));\n` +
    `  const conditions = aiRegistry.conditionNames().filter((n) => !beforeConds.has(n));\n` +
    `  return { components: getUserComponents(), actions, conditions };\n` +
    `}\n`;

  const tmp = mkdtempSync(path.join(tmpdir(), 'estella-schema-'));
  const bundlePath = path.join(tmp, 'extract.mjs');
  const warnings: string[] = [];
  try {
    const { build } = await loadEsbuild();
    const result = await build({
      stdin: { contents: entry, resolveDir: root, loader: 'ts', sourcefile: 'extract-entry.ts' },
      bundle: true,
      format: 'esm',
      platform: 'node',
      target: 'node18',
      outfile: bundlePath,
      write: true,
      sourcemap: false,
      logLevel: 'silent',
      // Alias or anchor, never both; the alias also yields a single SDK instance.
      ...(opts.sdkDir
        ? { alias: esengineAlias(opts.sdkDir), plugins: [officialPackagesPlugin(opts.packagesDir)] }
        : { plugins: [esengineAnchor(), officialPackagesPlugin(opts.packagesDir)] }),
    });
    warnings.push(...result.warnings.map((w) => w.text));

    interface Extracted {
      components: Map<string, unknown>;
      actions: ProjectActionSchema[];
      conditions: string[];
    }
    const mod: { __extract(): Promise<Extracted> } = await import(pathToFileURL(bundlePath).href);
    const declared = await mod.__extract();
    // Sorted for deterministic output: the incremental cache compares it byte-wise. An unnamed
    // declaration (possible with an older pinned SDK) is reported here, before the sort would
    // throw an unhelpful TypeError.
    const schemas = [...declared.components.values()].map(toSchema);
    const unnamed = schemas.find((s) => typeof s.name !== 'string' || s.name === '');
    if (unnamed) {
      throw new Error(
        `a component was declared without a string name (got ${typeof unnamed.name}). `
        + "defineComponent takes the NAME first and the defaults second — defineComponent('MyThing', "
        + '{ speed: 100 }).',
      );
    }
    schemas.sort((a, b) => a.name.localeCompare(b.name));
    const actions = declared.actions
      .map((a) => normalizeAction(a))
      .sort((a, b) => a.name.localeCompare(b.name));
    const conditions = [...declared.conditions].sort();

    return {
      ok: true,
      outputPath: output({ components: schemas, actions, conditions }),
      schemas,
      actions,
      conditions,
      errors: [],
      warnings,
    };
  } catch (err) {
    const e = err as { errors?: { text: string }[]; warnings?: { text: string }[]; message?: string };
    return {
      ok: false,
      outputPath: null,
      schemas: [],
      actions: [],
      conditions: [],
      errors: e.errors?.map((x) => x.text) ?? [String(e.message ?? err)],
      warnings: e.warnings?.map((x) => x.text) ?? warnings,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
}

/** Drop the fields that carry no information, so the artifact stays readable. */
function normalizeAction(a: ProjectActionSchema): ProjectActionSchema {
  const out: ProjectActionSchema = { name: a.name };
  if (a.params && a.params.length) out.params = a.params;
  if (a.outputs && a.outputs.length) out.outputs = a.outputs;
  if (a.pure) out.pure = true;
  if (a.separator && a.separator !== ':') out.separator = a.separator;
  return out;
}

/** A user ComponentDef carries the field metadata; see sdk component.ts. */
interface UserComponentDef {
  _name: string;
  _default?: Record<string, unknown>;
  colorKeys?: readonly string[];
  assetFields?: readonly unknown[];
  spineFields?: unknown;
  entityFields?: readonly string[];
  animatableFields?: readonly string[];
  readonlyFields?: readonly string[];
  transientFields?: readonly string[];
  worldUnitFields?: readonly string[];
  fieldMeta?: Record<string, FieldMeta>;
}

/** Every field's metadata as JSON carries it, dropping only fields that declare nothing. */
export function pickFieldMeta(
  fieldMeta: UserComponentDef['fieldMeta'],
): ComponentSchema['fields'] | undefined {
  if (!fieldMeta) return undefined;
  const out: Record<string, SerializedFieldMeta> = {};
  for (const [key, meta] of Object.entries(fieldMeta)) {
    const m = JSON.parse(JSON.stringify(meta ?? {})) as SerializedFieldMeta;
    if (Object.keys(m).length) out[key] = m;
  }
  return Object.keys(out).length ? out : undefined;
}

function toSchema(def: unknown): ComponentSchema {
  const d = def as UserComponentDef;
  const defaults = d._default ?? {};
  const schema: ComponentSchema = {
    name: d._name,
    isTag: Object.keys(defaults).length === 0,
    default: defaults,
    colorKeys: [...(d.colorKeys ?? [])],
    assetFields: [...(d.assetFields ?? [])],
    entityFields: [...(d.entityFields ?? [])],
    animatableFields: [...(d.animatableFields ?? [])],
  };
  if (d.spineFields) schema.spineFields = d.spineFields;
  // Defaults are at the reference scale; the editor scales worldUnitFields.
  for (const list of ['readonlyFields', 'transientFields', 'worldUnitFields'] as const) {
    if (d[list]?.length) schema[list] = [...d[list]!];
  }
  const fields = pickFieldMeta(d.fieldMeta);
  if (fields) schema.fields = fields;
  return schema;
}
