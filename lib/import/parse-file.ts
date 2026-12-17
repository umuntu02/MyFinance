import * as XLSX from "xlsx";
import type { Cell } from "./types";

// ─────────────────────────────────────────────────────────────────────────────
// File parsing (CLIENT ONLY) — turns an uploaded XLSX/XLS/CSV into a raw 2D grid
// of native cells via SheetJS. The file is read entirely in the browser; nothing
// is uploaded or stored until the user confirms the import.
//
// Text files (CSV/TSV/TXT) are decoded HERE and read with `raw: true`, so every
// cell stays the exact text of the file. Letting SheetJS interpret them caused
// three silent corruptions on French statements:
//   - UTF-8 read as Latin-1   → "Libellé" became "LibellÃ©";
//   - "01/12/2026" read as a US date → 12 January instead of 1 December;
//   - "-45,30" read with "," as thousands separator → -4530 (×100).
// Dates and amounts are then parsed by the engine with the format detected (or
// chosen) in the mapping step. Real workbooks (XLSX/XLS) keep native cells.
// ─────────────────────────────────────────────────────────────────────────────

function isBinaryWorkbook(bytes: Uint8Array): boolean {
  const zip = bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK" — XLSX / ODS
  const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0; // XLS
  return zip || ole;
}

/** Decode a text export: UTF-8 when valid, otherwise Windows-1252 (older French bank exports). */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  return text.replace(/^﻿/, ""); // byte-order mark
}

export function parseSpreadsheet(buf: ArrayBuffer): Cell[][] {
  const bytes = new Uint8Array(buf);
  let wb: XLSX.WorkBook;
  if (isBinaryWorkbook(bytes)) {
    wb = XLSX.read(bytes, { type: "array", cellDates: true });
  } else {
    const text = decodeText(bytes);
    // HTML / XML "xls" exports keep SheetJS' own handling; plain text stays raw.
    const markup = /^\s*</.test(text);
    wb = XLSX.read(text, { type: "string", cellDates: true, raw: !markup });
  }

  const firstSheet = wb.SheetNames[0];
  const ws = firstSheet ? wb.Sheets[firstSheet] : undefined;
  if (!ws) return [];

  const grid = XLSX.utils.sheet_to_json<Cell[]>(ws, {
    header: 1,
    raw: true,
    blankrows: false,
    defval: null,
  });

  return grid.map((row) => (Array.isArray(row) ? row : []));
}

export async function readSpreadsheet(file: File): Promise<Cell[][]> {
  return parseSpreadsheet(await file.arrayBuffer());
}
