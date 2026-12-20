import type {
  LoadedCalInfoFile,
  LoadedCalibrationLinesFile,
  LoadedRegistryFile,
  LoadedSample,
} from '../components/Sidebar';
import type { LoadedGenericFile } from './genericFiles';
import type { LoadedImageFile } from './imageFiles';

export type ExplorerFileTypeFilter = 'all' | 'wdf' | 'reg' | 'cal' | 'lns' | 'img' | 'txt' | 'other';

export interface ExplorerFilterCriteria {
  query: string;
  fileType: ExplorerFileTypeFilter;
  laser: string; // 'all' or canonical label like '532 nm'
}

export interface ExplorerFilterInput {
  samples: readonly LoadedSample[];
  registryFiles: readonly LoadedRegistryFile[];
  calInfoFiles: readonly LoadedCalInfoFile[];
  calLinesFiles: readonly LoadedCalibrationLinesFile[];
  imageFiles?: readonly LoadedImageFile[];
  genericFiles?: readonly LoadedGenericFile[];
}

export interface ExplorerFilterResult {
  samples: LoadedSample[];
  registryFiles: LoadedRegistryFile[];
  calInfoFiles: LoadedCalInfoFile[];
  calLinesFiles: LoadedCalibrationLinesFile[];
  imageFiles: LoadedImageFile[];
  genericFiles: LoadedGenericFile[];
  totalMatched: number;
  isFilterActive: boolean;
}

const KNOWN_RAMAN_LASERS_NM = [
  244, 266, 325, 355, 405, 442, 457, 473, 488, 514.5, 532, 633, 638, 660, 785, 830, 1064,
];

/**
 * Snap a raw wavelength (e.g. 532.04 nm from 1e7 / laserWavenumber) to a clean
 * canonical Raman laser label like "532 nm" or "514.5 nm".
 */
export function canonicalizeLaserNm(rawNm: number): string | null {
  if (!Number.isFinite(rawNm) || rawNm < 200 || rawNm > 1600) return null;
  let bestKnown: number | null = null;
  let bestDist = 1.8001;
  for (const known of KNOWN_RAMAN_LASERS_NM) {
    const d = Math.abs(rawNm - known);
    if (d < bestDist) {
      bestDist = d;
      bestKnown = known;
    }
  }
  if (bestKnown !== null) {
    return `${bestKnown} nm`;
  }
  const rounded = Math.round(rawNm);
  return `${rounded} nm`;
}

/**
 * Extract one or more canonical laser labels (e.g. "660 nm", "532 nm") from a filename
 * or instrument laser name string.
 */
export function extractLaserLabelsFromText(text: string | null | undefined): string[] {
  if (!text) return [];
  const found = new Set<string>();

  // Explicit "<num>nm" or "<num> nm" matches (e.g. "532nm_1800", "785 nm Edge")
  const explicitRegex = /(?:^|[^0-9])(\d{3,4}(?:\.\d)?)\s*nm\b/gi;
  let match: RegExpExecArray | null;
  while ((match = explicitRegex.exec(text)) !== null) {
    const label = canonicalizeLaserNm(Number(match[1]));
    if (label) found.add(label);
  }

  // Known Raman laser tokens delimited by start/separator (e.g. "Virsa_660_1500.lns", "405-2400 P1 HiRes", "660  P2-HiRes")
  const tokenRegex = /(?:^|[^0-9])(244|266|325|355|405|442|457|473|488|514\.5|514|532|633|638|660|785|830|1064)(?:$|[^0-9])/g;
  while ((match = tokenRegex.exec(text)) !== null) {
    const label = canonicalizeLaserNm(Number(match[1]));
    if (label) found.add(label);
  }

  return Array.from(found);
}

export function getSampleLaserLabels(sample: LoadedSample): string[] {
  const labels = new Set<string>();

  const wn = sample.wdf.header.laserWavenumber;
  if (Number.isFinite(wn) && wn > 1000) {
    const label = canonicalizeLaserNm(1e7 / wn);
    if (label) labels.add(label);
  }

  const wxdaLaser = sample.wdf.propertySets['WXDA']?.['LaserName'];
  if (typeof wxdaLaser === 'string') {
    for (const l of extractLaserLabelsFromText(wxdaLaser)) labels.add(l);
  }

  if (labels.size === 0) {
    for (const l of extractLaserLabelsFromText(sample.fileName)) labels.add(l);
  }

  return Array.from(labels);
}

export function getRegistryLaserLabels(reg: LoadedRegistryFile): string[] {
  const labels = new Set<string>();
  for (const laser of reg.summary.lasers) {
    if (laser.wavelengthNm !== null) {
      const parsedNm =
        typeof laser.wavelengthNm === 'number'
          ? laser.wavelengthNm
          : Number.parseFloat(String(laser.wavelengthNm));
      if (Number.isFinite(parsedNm)) {
        const label = canonicalizeLaserNm(parsedNm);
        if (label) labels.add(label);
      }
    }
    for (const l of extractLaserLabelsFromText(laser.laserName)) {
      labels.add(l);
    }
  }
  for (const l of extractLaserLabelsFromText(reg.fileName)) {
    labels.add(l);
  }
  return Array.from(labels);
}

export function getCalInfoLaserLabels(cal: LoadedCalInfoFile): string[] {
  const labels = new Set<string>();
  for (const l of extractLaserLabelsFromText(cal.calInfo.laserName)) labels.add(l);
  for (const l of extractLaserLabelsFromText(cal.fileName)) labels.add(l);
  return Array.from(labels);
}

export function getCalLinesLaserLabels(lns: LoadedCalibrationLinesFile): string[] {
  return extractLaserLabelsFromText(lns.fileName);
}

export function getImageLaserLabels(img: LoadedImageFile): string[] {
  const labels = new Set<string>();
  for (const l of extractLaserLabelsFromText(img.fileName)) labels.add(l);
  for (const l of extractLaserLabelsFromText(img.folderName)) labels.add(l);
  return Array.from(labels);
}

export function getGenericFileLaserLabels(file: LoadedGenericFile): string[] {
  const labels = new Set<string>();
  for (const l of extractLaserLabelsFromText(file.fileName)) labels.add(l);
  for (const l of extractLaserLabelsFromText(file.folderName)) labels.add(l);
  return Array.from(labels);
}

function parseLaserSortOrder(label: string): number {
  const n = Number.parseFloat(label);
  return Number.isFinite(n) ? n : 99999;
}

/**
 * Collect all unique laser wavelength labels present across all currently loaded Explorer files,
 * sorted from shortest wavelength (UV/blue) to longest wavelength (NIR).
 */
export function collectAvailableExplorerLasers(input: ExplorerFilterInput): string[] {
  const set = new Set<string>();
  for (const s of input.samples) {
    for (const l of getSampleLaserLabels(s)) set.add(l);
  }
  for (const r of input.registryFiles) {
    for (const l of getRegistryLaserLabels(r)) set.add(l);
  }
  for (const c of input.calInfoFiles) {
    for (const l of getCalInfoLaserLabels(c)) set.add(l);
  }
  for (const lns of input.calLinesFiles) {
    for (const l of getCalLinesLaserLabels(lns)) set.add(l);
  }
  for (const img of input.imageFiles ?? []) {
    for (const l of getImageLaserLabels(img)) set.add(l);
  }
  for (const gf of input.genericFiles ?? []) {
    for (const l of getGenericFileLaserLabels(gf)) set.add(l);
  }
  return Array.from(set).sort((a, b) => parseLaserSortOrder(a) - parseLaserSortOrder(b));
}

function matchesTextQuery(haystacks: Array<string | null | undefined>, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const combined = haystacks
    .filter((h): h is string => Boolean(h))
    .join(' ')
    .toLowerCase();
  return tokens.every((tok) => combined.includes(tok));
}

/**
 * Filter all Explorer collections (WDF, REG/RRG, CalInfo, .lns, BMP/JPEG images) by text query,
 * file type, and laser wavelength.
 */
export function filterExplorerFiles(
  input: ExplorerFilterInput,
  criteria: ExplorerFilterCriteria,
): ExplorerFilterResult {
  const normalizedQuery = criteria.query.trim().toLowerCase();
  const { fileType, laser } = criteria;
  const isLaserFiltered = laser !== 'all' && laser.trim() !== '';
  const isFilterActive = normalizedQuery.length > 0 || fileType !== 'all' || isLaserFiltered;

  const samples =
    fileType === 'all' || fileType === 'wdf'
      ? input.samples.filter((s) => {
          const laserLabels = getSampleLaserLabels(s);
          if (isLaserFiltered && !laserLabels.includes(laser)) return false;
          return matchesTextQuery(
            [
              s.fileName,
              s.folderName,
              s.wdf.header.title,
              s.wdf.summary.spectrometerSerialNumber,
              typeof s.wdf.propertySets['WXDA']?.['LaserName'] === 'string'
                ? (s.wdf.propertySets['WXDA']['LaserName'] as string)
                : null,
              typeof s.wdf.propertySets['WXDA']?.['GratingName'] === 'string'
                ? (s.wdf.propertySets['WXDA']['GratingName'] as string)
                : null,
              ...laserLabels,
            ],
            normalizedQuery,
          );
        })
      : [];

  const registryFiles =
    fileType === 'all' || fileType === 'reg'
      ? input.registryFiles.filter((r) => {
          const laserLabels = getRegistryLaserLabels(r);
          if (isLaserFiltered && !laserLabels.includes(laser)) return false;
          return matchesTextQuery(
            [
              r.fileName,
              r.folderName,
              r.summary.metadata.instrumentSerialNumber,
              r.summary.metadata.instrumentFamily,
              ...laserLabels,
            ],
            normalizedQuery,
          );
        })
      : [];

  const calInfoFiles =
    fileType === 'all' || fileType === 'cal'
      ? input.calInfoFiles.filter((c) => {
          const laserLabels = getCalInfoLaserLabels(c);
          if (isLaserFiltered && !laserLabels.includes(laser)) return false;
          return matchesTextQuery(
            [
              c.fileName,
              c.folderName,
              c.calInfo.laserName,
              c.calInfo.gratingName,
              c.calInfo.instrumentSerial,
              `${c.calInfo.grooveDensity}`,
              ...laserLabels,
            ],
            normalizedQuery,
          );
        })
      : [];

  const calLinesFiles =
    fileType === 'all' || fileType === 'lns'
      ? input.calLinesFiles.filter((lns) => {
          const laserLabels = getCalLinesLaserLabels(lns);
          if (isLaserFiltered && !laserLabels.includes(laser)) return false;
          return matchesTextQuery([lns.fileName, lns.folderName, ...laserLabels], normalizedQuery);
        })
      : [];

  const imageFiles =
    fileType === 'all' || fileType === 'img'
      ? (input.imageFiles ?? []).filter((img) => {
          const laserLabels = getImageLaserLabels(img);
          if (isLaserFiltered && !laserLabels.includes(laser)) return false;
          return matchesTextQuery(
            [img.fileName, img.folderName, img.format, ...laserLabels],
            normalizedQuery,
          );
        })
      : [];

  const genericFiles =
    fileType === 'all' || fileType === 'txt' || fileType === 'other'
      ? (input.genericFiles ?? []).filter((gf) => {
          if (fileType === 'txt' && gf.kind !== 'text') return false;
          if (fileType === 'other' && gf.kind !== 'unparsed') return false;
          const laserLabels = getGenericFileLaserLabels(gf);
          if (isLaserFiltered && !laserLabels.includes(laser)) return false;
          return matchesTextQuery(
            [
              gf.fileName,
              gf.folderName,
              gf.extension,
              gf.textContent && gf.textContent.length <= 8192 ? gf.textContent : null,
              ...laserLabels,
            ],
            normalizedQuery,
          );
        })
      : [];

  return {
    samples,
    registryFiles,
    calInfoFiles,
    calLinesFiles,
    imageFiles,
    genericFiles,
    totalMatched:
      samples.length +
      registryFiles.length +
      calInfoFiles.length +
      calLinesFiles.length +
      imageFiles.length +
      genericFiles.length,
    isFilterActive,
  };
}
