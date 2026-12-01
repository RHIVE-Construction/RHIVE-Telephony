import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build as viteBuild, defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

/**
 * Chrome MV3 multi-entry helper plugin:
 * - Primary Vite pass compiles `sidepanel.html` (+ `sidepanel.js`) and `offscreen.html` (+ `offscreen.js`)
 *   alongside `public/manifest.json` and `public/icons/*`.
 * - Secondary self-contained passes emit:
 *   1. `dist/background.js` (self-contained MV3 ES Service Worker, zero external chunk fetches)
 *   2. `dist/clickToCall.js` (self-contained IIFE Content Script so Gmail/Drive/Roofr injection never hits ESM issues)
 */
function mv3StandaloneEntriesPlugin(): Plugin {
  let isBuildingStandalone = false;

  return {
    name: 'rhive-mv3-standalone-entries',
    apply: 'build',
    async closeBundle() {
      if (isBuildingStandalone) return;
      isBuildingStandalone = true;
      try {
        await viteBuild({
          configFile: false,
          root: __dirname,
          publicDir: false,
          logLevel: 'warn',
          build: {
            outDir: 'dist',
            emptyOutDir: false,
            sourcemap: false,
            target: 'es2022',
            lib: {
              entry: resolve(__dirname, 'src/background.ts'),
              formats: ['es'],
              fileName: () => 'background.js',
            },
            rollupOptions: {
              output: {
                inlineDynamicImports: true,
              },
            },
          },
        });

        await viteBuild({
          configFile: false,
          root: __dirname,
          publicDir: false,
          logLevel: 'warn',
          build: {
            outDir: 'dist',
            emptyOutDir: false,
            sourcemap: false,
            target: 'es2022',
            lib: {
              entry: resolve(__dirname, 'src/content/clickToCall.ts'),
              name: 'RhiveClickToCall',
              formats: ['iife'],
              fileName: () => 'clickToCall.js',
            },
            rollupOptions: {
              output: {
                inlineDynamicImports: true,
              },
            },
          },
        });
      } finally {
        isBuildingStandalone = false;
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), mv3StandaloneEntriesPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      input: {
        sidepanel: resolve(__dirname, 'sidepanel.html'),
        offscreen: resolve(__dirname, 'offscreen.html'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
