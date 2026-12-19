// Bundle the CodeMirror editor into public/vendor/editor.js (the app itself has no build step).
import { build } from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
await build({
  entryPoints: [path.join(root, 'editor-src', 'editor.js')],
  outfile: path.join(root, 'public', 'vendor', 'editor.js'),
  bundle: true,
  format: 'esm',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
  logLevel: 'info',
});
