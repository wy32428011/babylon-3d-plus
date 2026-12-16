import { viewerCodeSplitting } from './scripts/babylon-build-chunks';
import { escapeJsChunkNonAsciiLiterals } from './scripts/viewer-ascii-escape';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { createViewerTemplateCapabilities, VIEWER_TEMPLATE_CAPABILITIES_PATH } from './electron/ipc/viewerTemplateCapabilities';
import { buildAnalysisPlugins } from './scripts/build-analysis-plugin';

const workspaceRoot = path.dirname(fileURLToPath(import.meta.url));

/**
 * 将最终压缩后的 Viewer JS 产物（含普通 chunk 与 Worker asset .js）中的非 ASCII 字符安全转义为 \uXXXX，
 * 在 generateBundle（Rolldown/Oxc 压缩之后、writeBundle 签名之前）执行，避免 minifier 还原中文导致缺失 charset=utf-8 的旧版代理下乱码。
 */
function viewerAsciiEscapePlugin(): Plugin {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const encoder = new TextEncoder();
  return {
    name: 'viewer-ascii-escape',
    enforce: 'post',
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (!/\.m?js$/i.test(output.fileName)) continue;
        if (output.type === 'chunk') {
          output.code = escapeJsChunkNonAsciiLiterals(output.code);
        } else if (output.type === 'asset') {
          if (typeof output.source === 'string') {
            output.source = escapeJsChunkNonAsciiLiterals(output.source);
          } else if (output.source instanceof Uint8Array) {
            const decoded = decoder.decode(output.source);
            const escaped = escapeJsChunkNonAsciiLiterals(decoded);
            if (escaped !== decoded) {
              output.source = encoder.encode(escaped);
            }
          }
        }
      }
    },
  };
}

function viewerCapabilitiesPlugin(): Plugin {
  return {
    name: 'viewer-template-capabilities',
    enforce: 'post',
    async writeBundle(options, bundle) {
      if (!options.dir) throw new Error('Viewer 能力清单需要有效的构建输出目录。');
      const outputRoot = options.dir;
      const outputs = Object.values(bundle);
      const readOutput = async (fileName: string) => ({
        path: fileName, content: await fs.readFile(path.resolve(outputRoot, fileName)),
      });
      // Vite 内置的后置处理仍会改变 generateBundle 中的入口；只对最终落盘字节签名。
      // 全部 JS chunk（含可见的 worker 输出）和 CSS 都属于当前 Viewer 的必要运行代码。
      const entryFiles = await Promise.all(outputs.filter(output => output.type === 'chunk'
        || ['index.html', 'inspection.html'].includes(output.fileName) || /\.(?:css|js)$/.test(output.fileName))
        .map(output => readOutput(output.fileName)));
      const openingAssets = await Promise.all(outputs.flatMap(output => {
        if (output.type !== 'asset') return [];
        const sourceName = output.names.find(name => /^asset-(?:10|[1-9])\.webp$/.test(name));
        return sourceName ? [readOutput(output.fileName).then(file => ({ id: sourceName.slice(0, -5), ...file }))] : [];
      }));
      const manifest = createViewerTemplateCapabilities(entryFiles, openingAssets);
      await fs.writeFile(path.join(outputRoot, VIEWER_TEMPLATE_CAPABILITIES_PATH),
        JSON.stringify(manifest, null, 2) + '\n');
    },
  };
}

/** 构建可被部署导出器直接复制的独立 Web Viewer 模板。 */
export default defineConfig({
  root: path.join(workspaceRoot, 'src', 'player'),
  base: './',
  cacheDir: process.env.VITE_CACHE_DIR || path.join(workspaceRoot, 'node_modules', '.vite-viewer'),
  publicDir: path.join(workspaceRoot, 'public'),
  plugins: [react(), viewerAsciiEscapePlugin(), viewerCapabilitiesPlugin(), ...buildAnalysisPlugins('viewer')],
  build: {
    rolldownOptions: {
      input: {
        index: path.join(workspaceRoot, 'src', 'player', 'index.html'),
        inspection: path.join(workspaceRoot, 'src', 'player', 'inspection.html'),
      },
      output: { strictExecutionOrder: true, codeSplitting: viewerCodeSplitting() },
    },
    outDir: path.join(workspaceRoot, 'dist-viewer-template'),
    emptyOutDir: true,
  },
});
