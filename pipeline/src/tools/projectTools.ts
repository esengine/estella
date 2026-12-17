// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file    projectTools.ts
 * @brief   A project's settings for the optional tools it uses.
 *
 * A tool is off unless the project switches it on; off, the engine never looks for, mentions or downloads it.
 */

/** One `luban.conf` target (client, server, ...) built as code and data, each in its own folder. */
export interface LubanOutput {
  target: string;
  codeTarget: string;
  dataTarget: string;
  /** Project-relative. */
  codeDir: string;
  /** Project-relative. */
  dataDir: string;
}

/** Luban turns designers' Excel tables into JSON and the TypeScript that reads it. */
export interface LubanSetting {
  enabled: boolean;
  /** Project-relative. */
  conf: string;
  /** One Luban run each; at least one. */
  outputs: LubanOutput[];
}

export interface ProtobufSetting {
  enabled: boolean;
  /** Project-relative. */
  protoDir: string;
  /** Project-relative. */
  outDir: string;
}

export interface ProjectTools {
  luban?: LubanSetting;
  protobuf?: ProtobufSetting;
}

export const PROTOBUF_DEFAULTS: Omit<ProtobufSetting, 'enabled'> = {
  protoDir: 'proto',
  outDir: 'src/proto',
};

export const LUBAN_OUTPUT_DEFAULTS: LubanOutput = {
  target: 'client',
  codeTarget: 'typescript-json',
  dataTarget: 'json',
  codeDir: 'src/gen',
  dataDir: 'assets/data',
};

export const LUBAN_DEFAULTS: Omit<LubanSetting, 'enabled'> = {
  conf: 'config/luban/luban.conf',
  outputs: [{ ...LUBAN_OUTPUT_DEFAULTS }],
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

/** A project-relative path with `/` separators that cannot leave the project. */
export function projectRelativePath(value: string, what: string, tool = 'luban'): string {
  const clean = value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!clean || clean.startsWith('/') || /^[A-Za-z]:/.test(clean) || clean.split('/').some((part) => part === '..' || part === '')) {
    throw new Error(`tools.${tool}.${what} must be a path inside the project, not "${value}"`);
  }
  return clean;
}

function text(raw: Record<string, unknown>, key: string, fallback: string, isPath: boolean, where = key): string {
  const value = raw[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string') throw new Error(`tools.luban.${where} must be text`);
  if (isPath) return projectRelativePath(value, where);
  if (!NAME.test(value)) throw new Error(`tools.luban.${where} "${value}" must be a name made of letters, digits, "-", "_" and "."`);
  return value;
}

function lubanOutput(raw: Record<string, unknown>, where: string): LubanOutput {
  const d = LUBAN_OUTPUT_DEFAULTS;
  return {
    target: text(raw, 'target', d.target, false, `${where}target`),
    codeTarget: text(raw, 'codeTarget', d.codeTarget, false, `${where}codeTarget`),
    dataTarget: text(raw, 'dataTarget', d.dataTarget, false, `${where}dataTarget`),
    codeDir: text(raw, 'codeDir', d.codeDir, true, `${where}codeDir`),
    dataDir: text(raw, 'dataDir', d.dataDir, true, `${where}dataDir`),
  };
}

const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/**
 * The outputs of a `luban` section. Output fields written in the section itself (`target`, `codeDir`, ...) are its only
 * output. Two outputs may not build one target or nest folders: each run replaces what is in its folders.
 */
function lubanOutputs(l: Record<string, unknown>): LubanOutput[] {
  if (l.outputs === undefined) return [lubanOutput(l, '')];
  if (!Array.isArray(l.outputs) || l.outputs.length === 0) throw new Error('tools.luban.outputs must be a list of at least one output');
  const outputs = l.outputs.map((o, i) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error(`tools.luban.outputs[${i}] must be an object`);
    return lubanOutput(o as Record<string, unknown>, `outputs[${i}].`);
  });
  const dirs: Array<{ dir: string; what: string; owner: number }> = [];
  outputs.forEach((o, i) => {
    if (outputs.findIndex((x) => x.target === o.target) !== i) throw new Error(`tools.luban.outputs builds the target "${o.target}" twice`);
    for (const [dir, what] of [[o.codeDir, 'code'], [o.dataDir, 'data']] as const) {
      const clash = dirs.find((d) => d.owner !== i && overlaps(d.dir, dir));
      if (clash) throw new Error(`tools.luban.outputs: the ${what} folder of "${o.target}" (${dir}) and ${clash.what} (${clash.dir}) are the same folder or one holds the other; give each its own`);
      dirs.push({ dir, what: `the ${what} folder of "${o.target}"`, owner: i });
    }
  });
  return outputs;
}

/** Undefined when the section names nothing; throws on a value that cannot be used. */
export function parseProjectTools(raw: unknown): ProjectTools | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const tools: ProjectTools = {};
  const luban = (raw as Record<string, unknown>).luban;
  if (luban && typeof luban === 'object' && !Array.isArray(luban)) {
    const l = luban as Record<string, unknown>;
    if (l.enabled !== undefined && typeof l.enabled !== 'boolean') throw new Error('tools.luban.enabled must be true or false');
    tools.luban = {
      enabled: l.enabled === true,
      conf: text(l, 'conf', LUBAN_DEFAULTS.conf, true),
      outputs: lubanOutputs(l),
    };
  }
  const protobuf = (raw as Record<string, unknown>).protobuf;
  if (protobuf && typeof protobuf === 'object' && !Array.isArray(protobuf)) {
    const p = protobuf as Record<string, unknown>;
    if (p.enabled !== undefined && typeof p.enabled !== 'boolean') throw new Error('tools.protobuf.enabled must be true or false');
    const dir = (key: keyof typeof PROTOBUF_DEFAULTS): string => {
      const value = p[key];
      if (value === undefined) return PROTOBUF_DEFAULTS[key];
      if (typeof value !== 'string') throw new Error(`tools.protobuf.${key} must be text`);
      return projectRelativePath(value, key, 'protobuf');
    };
    tools.protobuf = { enabled: p.enabled === true, protoDir: dir('protoDir'), outDir: dir('outDir') };
  }
  return Object.keys(tools).length > 0 ? tools : undefined;
}
