/**
 * Utilities for identifying Renishaw WiRE dated registry backup files
 * (`<Serial Number>_YYYYMMDD_sys.rrg` and `<Serial Number>_YYYYMMDD_usr.rrg` / `_use.rrg`)
 * and determining the most recent backup per folder/serial/type.
 */

export interface RrgBackupInfo {
  serialNumber: string;
  /** Numeric YYYYMMDD stamp for chronological comparison (e.g. 20250813). */
  dateStamp: number;
  /** ISO-like YYYY-MM-DD display date for tooltips. */
  dateFormatted: string;
  /** Backup type: 'sys' (system/HKLM), 'usr' (user/HKCU, matches _usr and _use), or 'other'. */
  kind: 'sys' | 'usr' | 'other';
}

const TYPED_RRG_PATTERN = /^(.+?)_(\d{4})(\d{2})(\d{2})_(sys|usr|use)\.rrg$/i;
const GENERIC_DATED_RRG_PATTERN = /^(.+?)_(\d{4})(\d{2})(\d{2})(?:_[^.]+)?\.rrg$/i;
const RRG_EXTENSION_RE = /\.rrg$/i;

export function isRrgFileName(fileName: string): boolean {
  return RRG_EXTENSION_RE.test(fileName.trim());
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1990 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatEpochDate(ms: number, includeTime: boolean): string {
  const dt = new Date(ms);
  const datePart = `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
  if (!includeTime) return datePart;
  return `${datePart} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

function dateStampFromEpoch(ms: number): number {
  const dt = new Date(ms);
  return dt.getFullYear() * 10000 + (dt.getMonth() + 1) * 100 + dt.getDate();
}

function inferUndatedRrgKind(fileName: string): 'sys' | 'usr' | 'other' {
  const lower = fileName.trim().toLowerCase();
  if (/(?:^|[\s_-])sys\.rrg$/.test(lower)) return 'sys';
  if (/(?:^|[\s_-])(?:usr|use)\.rrg$/.test(lower)) return 'usr';
  return 'other';
}

/**
 * Format a `.rrg` file's modified date for display under its name in the Explorer tree.
 * Prefers the real `lastModified` timestamp when available and falls back to the filename date.
 */
export function formatRrgModifiedDate(file: {
  fileName: string;
  lastModified?: number | null;
  lastModifiedHasTime?: boolean;
}): string | null {
  if (!isRrgFileName(file.fileName)) return null;
  if (
    typeof file.lastModified === 'number' &&
    Number.isFinite(file.lastModified) &&
    file.lastModified > 0
  ) {
    return formatEpochDate(file.lastModified, Boolean(file.lastModifiedHasTime));
  }
  return parseRrgBackupMeta(file.fileName)?.dateFormatted ?? null;
}

/**
 * Parse `<Serial Number>_YYYYMMDD_sys.rrg`, `<Serial Number>_YYYYMMDD_usr.rrg`,
 * or `_use.rrg` (plus generic `<Serial Number>_YYYYMMDD*.rrg` backups) into structured date metadata.
 */
export function parseRrgBackupMeta(fileName: string): RrgBackupInfo | null {
  const trimmed = fileName.trim();
  const typedMatch = trimmed.match(TYPED_RRG_PATTERN);
  if (typedMatch) {
    const [, serial, yStr, mStr, dStr, kindRaw] = typedMatch;
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    if (!isValidCalendarDate(year, month, day)) return null;
    const lowerKind = kindRaw.toLowerCase();
    return {
      serialNumber: serial.trim(),
      dateStamp: year * 10000 + month * 100 + day,
      dateFormatted: `${yStr}-${mStr}-${dStr}`,
      kind: lowerKind === 'sys' ? 'sys' : 'usr',
    };
  }

  const genericMatch = trimmed.match(GENERIC_DATED_RRG_PATTERN);
  if (genericMatch) {
    const [, serial, yStr, mStr, dStr] = genericMatch;
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    if (!isValidCalendarDate(year, month, day)) return null;
    return {
      serialNumber: serial.trim(),
      dateStamp: year * 10000 + month * 100 + day,
      dateFormatted: `${yStr}-${mStr}-${dStr}`,
      kind: 'other',
    };
  }

  return null;
}

/**
 * Compare two `.rrg` entries chronologically (positive when `a` is newer than `b`).
 * Prefers `lastModified` when both have distinct timestamps (>2s apart so batch-copied
 * files with identical mtimes fall back to filename date), then compares `dateStamp`.
 */
function compareRrgRecency(
  a: { lastModified: number | null; dateStamp: number },
  b: { lastModified: number | null; dateStamp: number },
): number {
  if (a.lastModified !== null && b.lastModified !== null) {
    const diff = a.lastModified - b.lastModified;
    if (Math.abs(diff) > 2000) return diff;
  }
  if (a.dateStamp !== b.dateStamp) {
    return a.dateStamp - b.dateStamp;
  }
  if (a.lastModified !== null && b.lastModified !== null) {
    return a.lastModified - b.lastModified;
  }
  if (a.lastModified !== null) return 1;
  if (b.lastModified !== null) return -1;
  return 0;
}

/**
 * Return a Map of `file.id -> RrgBackupInfo` for the most recent `.rrg`
 * backup file(s) within each `(folderName, serialNumber, kind)` group.
 * Supports both dated Renishaw filenames (`<Serial>_YYYYMMDD_sys/usr.rrg`)
 * and undated `.rrg` files using `lastModified`.
 */
export function findMostRecentRrgIds(
  files: ReadonlyArray<{
    id: string;
    fileName: string;
    folderName: string | null;
    lastModified?: number | null;
  }>,
): Map<string, RrgBackupInfo> {
  interface CandidateEntry {
    id: string;
    groupKey: string;
    info: RrgBackupInfo;
    lastModified: number | null;
  }

  const groups = new Map<string, CandidateEntry[]>();

  for (const file of files) {
    if (!isRrgFileName(file.fileName)) continue;
    const validMtime =
      typeof file.lastModified === 'number' &&
      Number.isFinite(file.lastModified) &&
      file.lastModified > 0
        ? file.lastModified
        : null;

    const parsed = parseRrgBackupMeta(file.fileName);
    let info: RrgBackupInfo;
    let groupKey: string;

    if (parsed) {
      info = parsed;
      groupKey = `${file.folderName ?? '__root__'}::${parsed.serialNumber.toUpperCase()}::${parsed.kind}`;
    } else if (validMtime !== null) {
      const kind = inferUndatedRrgKind(file.fileName);
      info = {
        serialNumber: '',
        dateStamp: dateStampFromEpoch(validMtime),
        dateFormatted: formatEpochDate(validMtime, false),
        kind,
      };
      groupKey = `${file.folderName ?? '__root__'}::__undated__::${kind}`;
    } else {
      continue;
    }

    const list = groups.get(groupKey) ?? [];
    list.push({ id: file.id, groupKey, info, lastModified: validMtime });
    groups.set(groupKey, list);
  }

  const winners = new Map<string, RrgBackupInfo>();
  for (const entries of groups.values()) {
    let best = entries[0];
    for (let i = 1; i < entries.length; i++) {
      const cur = entries[i];
      if (
        compareRrgRecency(
          { lastModified: cur.lastModified, dateStamp: cur.info.dateStamp },
          { lastModified: best.lastModified, dateStamp: best.info.dateStamp },
        ) > 0
      ) {
        best = cur;
      }
    }
    for (const entry of entries) {
      const cmp = compareRrgRecency(
        { lastModified: entry.lastModified, dateStamp: entry.info.dateStamp },
        { lastModified: best.lastModified, dateStamp: best.info.dateStamp },
      );
      if (cmp === 0) {
        winners.set(entry.id, entry.info);
      }
    }
  }
  return winners;
}

const KIND_ORDER: Record<'sys' | 'usr' | 'other', number> = {
  sys: 0,
  usr: 1,
  other: 2,
};

/**
 * Sort registry files within an Explorer folder so the Latest `.rrg` backups
 * appear at the very top, followed by older `.rrg` backups newest-to-oldest,
 * and plain `.reg` files alphabetically.
 */
export function sortRegistryFilesForExplorer<
  T extends {
    id: string;
    fileName: string;
    folderName: string | null;
    lastModified?: number | null;
  },
>(files: readonly T[]): T[] {
  if (files.length <= 1) return [...files];
  const latestMap = findMostRecentRrgIds(files);

  const metaById = new Map<
    string,
    {
      isRrg: boolean;
      isLatest: boolean;
      lastModified: number | null;
      dateStamp: number;
      kindOrder: number;
    }
  >();

  for (const file of files) {
    const isRrg = isRrgFileName(file.fileName);
    const parsed = isRrg ? parseRrgBackupMeta(file.fileName) : null;
    const validMtime =
      typeof file.lastModified === 'number' &&
      Number.isFinite(file.lastModified) &&
      file.lastModified > 0
        ? file.lastModified
        : null;
    const kind = parsed ? parsed.kind : isRrg ? inferUndatedRrgKind(file.fileName) : 'other';
    metaById.set(file.id, {
      isRrg,
      isLatest: latestMap.has(file.id),
      lastModified: validMtime,
      dateStamp: parsed ? parsed.dateStamp : validMtime !== null ? dateStampFromEpoch(validMtime) : 0,
      kindOrder: KIND_ORDER[kind],
    });
  }

  return [...files].sort((a, b) => {
    const ma = metaById.get(a.id)!;
    const mb = metaById.get(b.id)!;

    // 1. Latest .rrg files always appear first
    if (ma.isLatest !== mb.isLatest) return ma.isLatest ? -1 : 1;

    // 2. Other .rrg files before plain .reg files
    if (ma.isRrg !== mb.isRrg) return ma.isRrg ? -1 : 1;

    // 3. Newest .rrg files first
    if (ma.isRrg && mb.isRrg) {
      const recencyDiff = compareRrgRecency(
        { lastModified: mb.lastModified, dateStamp: mb.dateStamp },
        { lastModified: ma.lastModified, dateStamp: ma.dateStamp },
      );
      if (recencyDiff !== 0) return recencyDiff;

      if (ma.kindOrder !== mb.kindOrder) return ma.kindOrder - mb.kindOrder;
    }

    return a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: 'base' });
  });
}

