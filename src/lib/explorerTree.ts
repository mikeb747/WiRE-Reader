import type {
  LoadedCalInfoFile,
  LoadedCalibrationLinesFile,
  LoadedRegistryFile,
  LoadedSample,
} from '../components/Sidebar';
import type { LoadedGenericFile } from './genericFiles';
import type { LoadedImageFile } from './imageFiles';
import { sortRegistryFilesForExplorer } from './registryBackup';

export interface ExplorerTreeInput {
  samples: readonly LoadedSample[];
  registryFiles: readonly LoadedRegistryFile[];
  calInfoFiles: readonly LoadedCalInfoFile[];
  calLinesFiles: readonly LoadedCalibrationLinesFile[];
  imageFiles: readonly LoadedImageFile[];
  genericFiles?: readonly LoadedGenericFile[];
}

export interface ExplorerFolderNode {
  /** Single-segment display name of this folder (e.g. "Customer data"). */
  name: string;
  /** Normalized slash-separated path from root (e.g. "C3EX03/Customer data"). */
  fullPath: string;
  /** Zero-based nesting depth in the tree. */
  depth: number;
  /** Child folders directly inside this folder. */
  subfolders: ExplorerFolderNode[];
  /** Direct files living in this exact folder. */
  samples: LoadedSample[];
  registries: LoadedRegistryFile[];
  calInfos: LoadedCalInfoFile[];
  calLines: LoadedCalibrationLinesFile[];
  images: LoadedImageFile[];
  genericFiles: LoadedGenericFile[];
  /** Number of files living directly inside this folder (excluding subfolders). */
  directFileCount: number;
  /** True if this folder directly holds one or more files. */
  hasDirectFiles: boolean;
  /** Parent folders containing subfolders start expanded; leaf folders holding only files start collapsed. */
  defaultExpanded: boolean;
  /** Recursive counts across this folder and all descendant subfolders. */
  totalSamples: number;
  visibleSamples: number;
  totalRegistries: number;
  totalCalInfos: number;
  totalCalLines: number;
  totalImages: number;
  totalTextFiles: number;
  totalOtherFiles: number;
  totalFileCount: number;
}

export interface ExplorerTreeResult {
  ungroupedSamples: LoadedSample[];
  ungroupedRegistries: LoadedRegistryFile[];
  ungroupedCalInfos: LoadedCalInfoFile[];
  ungroupedCalLines: LoadedCalibrationLinesFile[];
  ungroupedImages: LoadedImageFile[];
  ungroupedGenericFiles: LoadedGenericFile[];
  rootFolders: ExplorerFolderNode[];
}

export function normalizeFolderPath(folderPath: string | null | undefined): string {
  if (!folderPath) return '';
  return folderPath
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter(Boolean)
    .join('/');
}

export function isFolderOrDescendant(
  folderName: string | null | undefined,
  targetFolderPath: string,
): boolean {
  const normFolder = normalizeFolderPath(folderName);
  const normTarget = normalizeFolderPath(targetFolderPath);
  if (!normFolder || !normTarget) return false;
  return normFolder === normTarget || normFolder.startsWith(`${normTarget}/`);
}

interface MutableFolderNode {
  name: string;
  fullPath: string;
  depth: number;
  childrenMap: Map<string, MutableFolderNode>;
  samples: LoadedSample[];
  registries: LoadedRegistryFile[];
  calInfos: LoadedCalInfoFile[];
  calLines: LoadedCalibrationLinesFile[];
  images: LoadedImageFile[];
  genericFiles: LoadedGenericFile[];
}

function createMutableNode(name: string, fullPath: string, depth: number): MutableFolderNode {
  return {
    name,
    fullPath,
    depth,
    childrenMap: new Map(),
    samples: [],
    registries: [],
    calInfos: [],
    calLines: [],
    images: [],
    genericFiles: [],
  };
}

function ensureFolderNode(
  roots: Map<string, MutableFolderNode>,
  rawFolderPath: string,
): MutableFolderNode | null {
  const normalized = normalizeFolderPath(rawFolderPath);
  if (!normalized) return null;
  const segments = normalized.split('/');
  let currentMap = roots;
  let currentPath = '';
  let node: MutableFolderNode | null = null;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    currentPath = currentPath ? `${currentPath}/${seg}` : seg;
    let existing = currentMap.get(seg);
    if (!existing) {
      existing = createMutableNode(seg, currentPath, i);
      currentMap.set(seg, existing);
    }
    node = existing;
    currentMap = existing.childrenMap;
  }

  return node;
}

function finalizeFolderNode(mut: MutableFolderNode): ExplorerFolderNode {
  const subfolders = Array.from(mut.childrenMap.values())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    .map(finalizeFolderNode);

  const sortedRegistries = sortRegistryFilesForExplorer(mut.registries);

  // Order text files before unparsed binary files, then alphabetically
  const sortedGenericFiles = [...mut.genericFiles].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'text' ? -1 : 1;
    return a.fileName.localeCompare(b.fileName, undefined, { numeric: true, sensitivity: 'base' });
  });

  const directFileCount =
    mut.samples.length +
    sortedRegistries.length +
    mut.calInfos.length +
    mut.calLines.length +
    mut.images.length +
    sortedGenericFiles.length;
  const hasDirectFiles = directFileCount > 0;
  // Folders that contain subfolders start expanded so the directory hierarchy (and root files like CountryTarget.txt)
  // are immediately visible, while leaf folders holding only files start collapsed.
  const defaultExpanded = subfolders.length > 0;

  let totalSamples = mut.samples.length;
  let visibleSamples = mut.samples.filter((s) => s.visible).length;
  let totalRegistries = sortedRegistries.length;
  let totalCalInfos = mut.calInfos.length;
  let totalCalLines = mut.calLines.length;
  let totalImages = mut.images.length;
  let totalTextFiles = sortedGenericFiles.filter((f) => f.kind === 'text').length;
  let totalOtherFiles = sortedGenericFiles.filter((f) => f.kind === 'unparsed').length;

  for (const child of subfolders) {
    totalSamples += child.totalSamples;
    visibleSamples += child.visibleSamples;
    totalRegistries += child.totalRegistries;
    totalCalInfos += child.totalCalInfos;
    totalCalLines += child.totalCalLines;
    totalImages += child.totalImages;
    totalTextFiles += child.totalTextFiles;
    totalOtherFiles += child.totalOtherFiles;
  }

  return {
    name: mut.name,
    fullPath: mut.fullPath,
    depth: mut.depth,
    subfolders,
    samples: mut.samples,
    registries: sortedRegistries,
    calInfos: mut.calInfos,
    calLines: mut.calLines,
    images: mut.images,
    genericFiles: sortedGenericFiles,
    directFileCount,
    hasDirectFiles,
    defaultExpanded,
    totalSamples,
    visibleSamples,
    totalRegistries,
    totalCalInfos,
    totalCalLines,
    totalImages,
    totalTextFiles,
    totalOtherFiles,
    totalFileCount:
      totalSamples +
      totalRegistries +
      totalCalInfos +
      totalCalLines +
      totalImages +
      totalTextFiles +
      totalOtherFiles,
  };
}

/**
 * Convert flat Explorer file lists with slash-delimited `folderName` paths into a nested
 * hierarchical folder tree where each folder displays only its own single-segment name.
 * Parent folders containing subfolders start expanded; leaf folders holding files start collapsed.
 */
export function buildExplorerTree(input: ExplorerTreeInput): ExplorerTreeResult {
  const ungroupedSamples: LoadedSample[] = [];
  const ungroupedRegistries: LoadedRegistryFile[] = [];
  const ungroupedCalInfos: LoadedCalInfoFile[] = [];
  const ungroupedCalLines: LoadedCalibrationLinesFile[] = [];
  const ungroupedImages: LoadedImageFile[] = [];
  const ungroupedGenericFiles: LoadedGenericFile[] = [];
  const roots = new Map<string, MutableFolderNode>();

  for (const sample of input.samples) {
    const node = sample.folderName ? ensureFolderNode(roots, sample.folderName) : null;
    if (node) node.samples.push(sample);
    else ungroupedSamples.push(sample);
  }

  for (const reg of input.registryFiles) {
    const node = reg.folderName ? ensureFolderNode(roots, reg.folderName) : null;
    if (node) node.registries.push(reg);
    else ungroupedRegistries.push(reg);
  }

  for (const cal of input.calInfoFiles) {
    const node = cal.folderName ? ensureFolderNode(roots, cal.folderName) : null;
    if (node) node.calInfos.push(cal);
    else ungroupedCalInfos.push(cal);
  }

  for (const lns of input.calLinesFiles) {
    const node = lns.folderName ? ensureFolderNode(roots, lns.folderName) : null;
    if (node) node.calLines.push(lns);
    else ungroupedCalLines.push(lns);
  }

  for (const img of input.imageFiles) {
    const node = img.folderName ? ensureFolderNode(roots, img.folderName) : null;
    if (node) node.images.push(img);
    else ungroupedImages.push(img);
  }

  for (const gf of input.genericFiles ?? []) {
    const node = gf.folderName ? ensureFolderNode(roots, gf.folderName) : null;
    if (node) node.genericFiles.push(gf);
    else ungroupedGenericFiles.push(gf);
  }

  const rootFolders = Array.from(roots.values())
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
    .map(finalizeFolderNode);

  return {
    ungroupedSamples,
    ungroupedRegistries: sortRegistryFilesForExplorer(ungroupedRegistries),
    ungroupedCalInfos,
    ungroupedCalLines,
    ungroupedImages,
    ungroupedGenericFiles,
    rootFolders,
  };
}

export function isFolderNodeExpanded(
  node: ExplorerFolderNode,
  expandedOverrides: Readonly<Record<string, boolean>>,
  forceExpandAll: boolean,
): boolean {
  if (forceExpandAll) return true;
  if (Object.prototype.hasOwnProperty.call(expandedOverrides, node.fullPath)) {
    return Boolean(expandedOverrides[node.fullPath]);
  }
  return node.defaultExpanded;
}

/**
 * Traverse the visual top-to-bottom order of visible WDF sample IDs across ungrouped files
 * and currently expanded folder tree branches (for Shift+Click range selection).
 */
export function collectVisibleTreeSampleIds(
  tree: ExplorerTreeResult,
  expandedOverrides: Readonly<Record<string, boolean>>,
  forceExpandAll: boolean,
): string[] {
  const ids: string[] = tree.ungroupedSamples.map((s) => s.id);

  const walk = (node: ExplorerFolderNode) => {
    if (!isFolderNodeExpanded(node, expandedOverrides, forceExpandAll)) return;
    for (const child of node.subfolders) {
      walk(child);
    }
    for (const sample of node.samples) {
      ids.push(sample.id);
    }
  };

  for (const root of tree.rootFolders) {
    walk(root);
  }

  return ids;
}
