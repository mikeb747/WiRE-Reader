/// <reference types="vite/client" />

declare module 'virtual:aistudio-default-system' {
  export interface DefaultSystemFileEntry {
    fileName: string;
    folderName: string;
    relativePath: string;
    url: string;
    byteLength: number;
    lastModified: number;
  }

  export const DEFAULT_SYSTEM_FILES: DefaultSystemFileEntry[];
}
