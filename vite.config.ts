import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { registerLoxerMiddlewares } from './server/viteMiddlewares';

/**
 * Copies public/ assets into dist/ on build while skipping public/uploads/,
 * since /uploads/* is served directly from public/uploads/ by localApiHandler.
 */
function copyPublicExcludingUploadsPlugin(): Plugin {
  let outDir = 'dist';
  let publicDir: string | false = 'public';

  return {
    name: 'copy-public-excluding-uploads',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
      publicDir = config.publicDir ? path.resolve(config.root, config.publicDir) : false;
    },
    closeBundle() {
      if (!publicDir || !fs.existsSync(publicDir)) return;
      fs.mkdirSync(outDir, { recursive: true });
      for (const entry of fs.readdirSync(publicDir)) {
        if (entry === 'uploads') continue;
        fs.cpSync(path.join(publicDir, entry), path.join(outDir, entry), {
          recursive: true,
          force: true,
        });
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  if (env.JWT_SECRET) process.env.JWT_SECRET = env.JWT_SECRET;
  if (env.VITE_USE_LOCAL_DB) process.env.VITE_USE_LOCAL_DB = env.VITE_USE_LOCAL_DB;
  if (env.ALLOW_LOCAL_ADMIN_BYPASS) process.env.ALLOW_LOCAL_ADMIN_BYPASS = env.ALLOW_LOCAL_ADMIN_BYPASS;

  const configuredPort = Number(process.env.PORT || env.PORT || 3035);

  return {
    server: {
      host: '0.0.0.0',
      port: configuredPort,
      strictPort: true,
      allowedHosts: true,
    },
    preview: {
      host: '0.0.0.0',
      port: configuredPort,
      strictPort: true,
      allowedHosts: true,
    },
    build: {
      copyPublicDir: false,
      chunkSizeWarningLimit: 1000,
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules')) {
              if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) {
                return 'vendor-react';
              }
              if (id.includes('lucide-react')) {
                return 'vendor-lucide';
              }
              if (id.includes('recharts') || id.includes('d3-')) {
                return 'vendor-charts';
              }
              if (id.includes('@supabase') || id.includes('dayjs')) {
                return 'vendor-core';
              }
            }
          },
        },
      },
    },
    plugins: [
      react(),
      copyPublicExcludingUploadsPlugin(),
      {
        name: 'job-api-integrations-proxy',
        configureServer(server) {
          registerLoxerMiddlewares(server, env);
        },
        configurePreviewServer(server) {
          registerLoxerMiddlewares(server, env);
        },
      },
    ],
  };
});
