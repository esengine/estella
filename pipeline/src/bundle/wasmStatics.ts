// SPDX-License-Identifier: Apache-2.0
// SPDX-FileCopyrightText: Copyright (c) 2024-present ESEngine Team
/**
 * @file  Whether a compiled module holds statics of its own: what it may not, in memory it shares with the engine.
 *
 * A static of the module's (initialised data, or zeroed) is placed by its linker at a fixed address from the
 * global base up, which in the engine's memory is the engine's own data: written there, it overwrites whatever
 * the engine keeps. Initialised data shows as a data segment. Zeroed data shows nowhere but in where the stack
 * starts: the linker puts the stack after the statics, so its pointer starts at the global base, plus the
 * statics, plus the stack's size.
 */

/** What a linked module owns of its memory: its data segments, and where its stack pointer starts. */
export interface WasmStatics {
  readonly dataSegments: number;
  /** The first defined global's init when it is a mutable i32 constant (the stack pointer), else null. */
  readonly stackPointer: number | null;
}

function leb(bytes: Uint8Array, at: { i: number }, signed = false): number {
  let result = 0;
  let shift = 0;
  let byte: number;
  do {
    byte = bytes[at.i++]!;
    result |= (byte & 0x7f) << shift;
    shift += 7;
  } while (byte & 0x80);
  if (signed && shift < 32 && (byte & 0x40)) result |= -1 << shift;
  return result;
}

/** Read a module's data segments and stack pointer from its sections. */
export function wasmStatics(bytes: Uint8Array): WasmStatics {
  if (bytes[0] !== 0 || bytes[1] !== 0x61 || bytes[2] !== 0x73 || bytes[3] !== 0x6d) throw new Error('not a wasm module');
  const at = { i: 8 };
  let dataSegments = 0;
  let stackPointer: number | null = null;
  while (at.i < bytes.length) {
    const id = bytes[at.i++]!;
    const size = leb(bytes, at);
    const end = at.i + size;
    if (id === 6) {
      const count = leb(bytes, at);
      if (count > 0) {
        at.i++; // valtype
        const mutable = bytes[at.i++] === 1;
        if (mutable && bytes[at.i] === 0x41) {
          at.i++;
          stackPointer = leb(bytes, at, true);
        }
      }
    } else if (id === 11) {
      dataSegments = leb(bytes, at);
    }
    at.i = end;
  }
  return { dataSegments, stackPointer };
}

/** Why a module linked to share the engine's memory may not be used, or null when it holds nothing of its own. */
export function ownedStatics(bytes: Uint8Array, emptyStackPointer: number): string | null {
  const s = wasmStatics(bytes);
  if (s.dataSegments > 0) return `it has ${s.dataSegments} data segment(s)`;
  if (s.stackPointer !== null && s.stackPointer !== emptyStackPointer) {
    return `its statics take ${s.stackPointer - emptyStackPointer} byte(s) at a fixed address`;
  }
  return null;
}
