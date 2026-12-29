import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

interface DefaultSystemManifestEntry {
  fileName: string;
  folderName: string;
  relativePath: string;
  url: string;
  byteLength: number;
  lastModified: number;
}

function scanDefaultSystemFiles(systemRoot: string, base: string): DefaultSystemManifestEntry[] {
  if (!fs.existsSync(systemRoot)) return [];
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const entries: DefaultSystemManifestEntry[] = [];

  function walk(absDir: string, relDir: string) {
    const dirents = fs.readdirSync(absDir, { withFileTypes: true });
    dirents.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    for (const d of dirents) {
      if (d.name.startsWith('.')) continue;
      const absChild = path.join(absDir, d.name);
      const relChild = relDir ? `${relDir}/${d.name}` : d.name;
      if (d.isDirectory()) {
        walk(absChild, relChild);
      } else if (d.isFile()) {
        const stat = fs.statSync(absChild);
        const encodedUrlPath = relChild
          .split('/')
          .map((seg) => encodeURIComponent(seg))
          .join('/');
        entries.push({
          fileName: d.name,
          folderName: relDir,
          relativePath: relChild,
          url: `${normalizedBase}__aistudio_system__/${encodedUrlPath}`,
          byteLength: stat.size,
          lastModified: Math.round(stat.mtimeMs),
        });
      }
    }
  }

  walk(systemRoot, '');
  return entries;
}

function getSystemMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.png') return 'image/png';
  if (ext === '.txt' || ext === '.lns' || ext === '.log' || ext === '.csv' || ext === '.md') {
    return 'text/plain; charset=utf-8';
  }
  if (ext === '.xlsm') return 'application/vnd.ms-excel.sheet.macroEnabled.12';
  if (ext === '.xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (ext === '.pdf') return 'application/pdf';
  return 'application/octet-stream';
}

export default defineConfig(() => {
  const base = process.env.GITHUB_PAGES_BASE || '/';
  const isPwaProdBuild = process.env.VITE_PWA_BUILD === 'true';
  const systemRoot = path.resolve(__dirname, 'System');
  const VIRTUAL_SYSTEM_ID = 'virtual:aistudio-default-system';
  const RESOLVED_VIRTUAL_SYSTEM_ID = `\0${VIRTUAL_SYSTEM_ID}`;

  return {
    base,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'aistudio-default-system',
        resolveId(id: string) {
          if (id === VIRTUAL_SYSTEM_ID) return RESOLVED_VIRTUAL_SYSTEM_ID;
          return null;
        },
        load(id: string) {
          if (id !== RESOLVED_VIRTUAL_SYSTEM_ID) return null;
          const manifest = isPwaProdBuild ? [] : scanDefaultSystemFiles(systemRoot, base);
          return `export const DEFAULT_SYSTEM_FILES = ${JSON.stringify(manifest)};`;
        },
        configureServer(server) {
          if (isPwaProdBuild) return;
          const prefix = '/__aistudio_system__/';
          server.middlewares.use((req, res, next) => {
            const rawUrl = req.url ?? '';
            const qIdx = rawUrl.indexOf('?');
            const urlPath = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
            const prefixIdx = urlPath.indexOf(prefix);
            if (prefixIdx === -1) {
              next();
              return;
            }
            const relEncoded = urlPath.slice(prefixIdx + prefix.length);
            let relDecoded: string;
            try {
              relDecoded = relEncoded
                .split('/')
                .map((seg) => decodeURIComponent(seg))
                .join(path.sep);
            } catch {
              res.statusCode = 400;
              res.end('Bad path encoding');
              return;
            }
            const resolved = path.resolve(systemRoot, relDecoded);
            if (!resolved.startsWith(systemRoot + path.sep) || !fs.existsSync(resolved)) {
              res.statusCode = 404;
              res.end('Not found');
              return;
            }
            let stat: fs.Stats;
            try {
              stat = fs.statSync(resolved);
              if (!stat.isFile()) {
                res.statusCode = 404;
                res.end('Not found');
                return;
              }
            } catch {
              res.statusCode = 404;
              res.end('Not found');
              return;
            }
            res.setHeader('Content-Type', getSystemMimeType(resolved));
            res.setHeader('Content-Length', String(stat.size));
            res.setHeader('Cache-Control', 'public, max-age=3600');
            if (req.method === 'HEAD') {
              res.end();
              return;
            }
            const stream = fs.createReadStream(resolved);
            stream.on('error', () => {
              if (!res.headersSent) {
                res.statusCode = 500;
              }
              res.end();
            });
            res.on('close', () => {
              stream.destroy();
            });
            stream.pipe(res);
          });
        },
        closeBundle(error?: Error) {
          if (error || isPwaProdBuild || !fs.existsSync(systemRoot)) return;
          const distSystemDir = path.resolve(__dirname, 'dist/__aistudio_system__');
          const manifest = scanDefaultSystemFiles(systemRoot, base);
          for (const entry of manifest) {
            const srcFile = path.join(systemRoot, ...entry.relativePath.split('/'));
            const destFile = path.join(distSystemDir, ...entry.relativePath.split('/'));
            fs.mkdirSync(path.dirname(destFile), { recursive: true });
            fs.copyFileSync(srcFile, destFile);
          }
        },
      },
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'icon.svg',
          'apple-touch-icon.png',
          'pwa-192x192.png',
          'pwa-512x512.png',
          'pwa-maskable-512x512.png',
        ],
        manifest: {
          id: base,
          name: 'WiRE Reader — Renishaw WiRE Parser',
          short_name: 'WiRE Reader',
          description:
            'Zero-dependency offline-capable viewer and analyzer for Renishaw WiRE (.wdf) Raman spectroscopy files.',
          theme_color: '#0F172A',
          background_color: '#F8FAFC',
          display: 'standalone',
          start_url: base,
          scope: base,
          icons: [
            {
              src: 'pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: 'pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          globIgnores: ['**/assets/aistudio/**', '**/__aistudio_system__/**'],
          navigateFallbackDenylist: [/^\/__aistudio_system__\//],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          runtimeCaching: [
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
        },
      }),
      // Strip bundled AI Studio demo files from dist/ during production GitHub PWA builds
      {
        name: 'exclude-demo-assets-in-pwa-build',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error || !isPwaProdBuild) {
            return;
          }
          const demoAssetsDir = path.resolve(__dirname, 'dist/assets/aistudio');
          if (fs.existsSync(demoAssetsDir)) {
            fs.rmSync(demoAssetsDir, {recursive: true, force: true});
          }
          const demoSystemDir = path.resolve(__dirname, 'dist/__aistudio_system__');
          if (fs.existsSync(demoSystemDir)) {
            fs.rmSync(demoSystemDir, {recursive: true, force: true});
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
