// Puts the built API in one file for Vercel, whose loader refuses CommonJS
// packages that load ESM ones (@nestjs/throttler loads @nestjs/common so).
import { cp } from 'node:fs/promises';
import { build } from 'esbuild';

/** Packages Nest and pg only try to load; leave out the ones not installed. */
const optional = {
  name: 'optional-packages',
  setup(b) {
    const filter = /^(@nestjs|@fastify|class-|pg-native|pino-pretty)/;
    b.onResolve({ filter }, async ({ path, pluginData, ...from }) => {
      if (pluginData === 'checked') return;
      const { importer, resolveDir, kind, namespace } = from;
      const found = await b.resolve(path, {
        importer,
        resolveDir,
        kind,
        namespace,
        pluginData: 'checked',
      });
      return found.errors.length ? { path, external: true } : found;
    });
  },
};

await build({
  entryPoints: ['dist/serverless.js'],
  outfile: 'dist/vercel/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  keepNames: true, // Nest shows and compares class names
  external: ['argon2'], // native code
  plugins: [optional],
  banner: {
    js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url); const __filename = import.meta.filename; const __dirname = import.meta.dirname;",
  },
  logLevel: 'warning',
});
await cp('dist/indigents/import/templates', 'dist/vercel/templates', {
  recursive: true,
});
