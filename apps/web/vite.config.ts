import { defineConfig } from 'vite';
import { cpSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export default defineConfig({ plugins:[{name:'local-excalidraw-fonts',closeBundle() { cpSync(join(dirname(require.resolve('@excalidraw/excalidraw')),'fonts'),join(import.meta.dirname,'dist/fonts'),{recursive:true}); }}] });
