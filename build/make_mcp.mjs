// Сборка MCP-сервера OntoLens в пакет .mcpb: один файл server/index.mjs + pdf.js рядом (динамическая загрузка воркера).
import { build } from 'esbuild';
import { mkdirSync, rmSync, copyFileSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DEPS = [join(ROOT, 'node_modules'), process.env.MCP_DEPS || '/home/claude/mcpdeps/node_modules'].filter(existsSync);
const OUT = join(ROOT, 'mcp-dist');
rmSync(OUT, { recursive: true, force: true });
mkdirSync(join(OUT, 'server'), { recursive: true });
await build({
  entryPoints: [join(ROOT, 'mcp/server.mjs')], bundle: true, platform: 'node', format: 'esm', target: 'node18',
  outfile: join(OUT, 'server/index.mjs'), external: ['pdfjs-dist', 'pdfjs-dist/*'], nodePaths: DEPS, legalComments: 'none',
  banner: { js: "import { createRequire as __cr } from 'module'; const require = __cr(import.meta.url);" },
});
const pdfSrc = DEPS.map((d) => join(d, 'pdfjs-dist')).find(existsSync);
const pdfDst = join(OUT, 'server/node_modules/pdfjs-dist');
mkdirSync(join(pdfDst, 'legacy/build'), { recursive: true });
for (const f of ['pdf.mjs', 'pdf.worker.mjs']) copyFileSync(join(pdfSrc, 'legacy/build', f), join(pdfDst, 'legacy/build', f));
const pj = JSON.parse(readFileSync(join(pdfSrc, 'package.json'), 'utf8'));
writeFileSync(join(pdfDst, 'package.json'), JSON.stringify({ name: 'pdfjs-dist', version: pj.version, type: 'module', exports: { './legacy/build/pdf.mjs': './legacy/build/pdf.mjs', './legacy/build/pdf.worker.mjs': './legacy/build/pdf.worker.mjs' } }, null, 1));
copyFileSync(join(pdfSrc, 'LICENSE'), join(pdfDst, 'LICENSE'));
copyFileSync(join(ROOT, 'mcp/manifest.json'), join(OUT, 'manifest.json'));
copyFileSync(join(ROOT, 'docs/PROPOSALS.md'), join(OUT, 'PROPOSALS.md'));
copyFileSync(join(ROOT, 'docs/MCP.md'), join(OUT, 'MCP.md'));
console.log('mcp-dist готов');
