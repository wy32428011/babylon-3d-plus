import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKSPACE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = path.join(WORKSPACE_ROOT, 'docs');
const OUTPUT_FILE = path.join(
  WORKSPACE_ROOT,
  'electron',
  'editor-agent',
  'builtinDocsKnowledgeChunks.ts',
);

const EXCLUDED_FILE_NAMES = new Set([
  'test-inventory.md',
  'changelog.md',
  'lessons.md',
]);

function inferCategory(fileName, title, body) {
  const hay = `${fileName} ${title} ${body.slice(0, 240)}`.toLowerCase();
  if (
    /\bgis\b|3d-?tiles?\b|\btilesets?\b|\bb3dm\b|\bgeojson\b|\bwgs-?84\b|\bgcj-?02\b|\becef\b|\bgeofence\b|\bbasemap\b|瓦片底图|离线瓦片|倾斜摄影|经纬度|地理锚点|电子围栏/.test(
      hay,
    )
  ) {
    return 'gis_spatial';
  }
  if (/cad|dxf|agv-map|agv-dxf|unit|米制/.test(hay)) return 'cad_units';
  if (/parametric|authoring|workbench|generator|parameter/.test(hay)) return 'parametric';
  if (/lighting|hybrid-lighting|shadow|skybox|bake|cycles|ibl/.test(hay)) return 'hybrid_lighting';
  if (/optimization|performance|thin-instance|instancing|cache|ktx2|density/.test(hay)) {
    return 'model_optimization';
  }
  if (/mqtt|telemetry|conveyor|stacker|cargo|locator|spawner|painting-line|drive/.test(hay)) {
    return 'twin_telemetry';
  }
  if (/effect|alarm|inspection|arrow|screen|floating-board/.test(hay)) {
    return 'effects_screens';
  }
  if (/camera|roam|opening|patrol|geographic/.test(hay)) {
    return 'cinematics_roam';
  }
  if (/publish|recovery|history|cache|deploy/.test(hay)) {
    return 'publish_history';
  }
  return 'scene_architecture';
}

function extractTags(fileName, title, body) {
  const baseName = fileName.replace(/\.md$/i, '');
  const parts = baseName.split(/[-_]+/).filter((w) => w.length >= 2);
  const keywords = new Set(parts.map((p) => p.toLowerCase()));
  const headingWords = title.match(/[a-zA-Z0-9_]{2,}|[\u4e00-\u9fa5]{2,6}/g) ?? [];
  for (const word of headingWords.slice(0, 6)) {
    keywords.add(word.toLowerCase());
  }
  const codeTerms = body.match(/`([A-Za-z0-9_.-]{3,32})`/g) ?? [];
  for (const raw of codeTerms.slice(0, 6)) {
    keywords.add(raw.slice(1, -1).toLowerCase());
  }
  return [...keywords].slice(0, 12);
}

function cleanSectionText(raw) {
  return raw
    .replace(/```[\s\S]*?```/g, (block) => {
      const lines = block.split(/\r?\n/).slice(0, 8);
      return lines.join(' ');
    })
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function splitMarkdownIntoChunks(fileName, content) {
  const lines = content.split(/\r?\n/);
  let docTitle = fileName.replace(/\.md$/i, '');
  const sections = [];
  let currentHeading = '概述';
  let buffer = [];

  for (const line of lines) {
    const h1 = /^#\s+(.+)$/.exec(line.trim());
    if (h1) {
      docTitle = h1[1].trim();
      continue;
    }
    const h2 = /^##\s+(.+)$/.exec(line.trim());
    if (h2) {
      if (buffer.length > 0) {
        sections.push({ heading: currentHeading, text: cleanSectionText(buffer.join('\n')) });
        buffer = [];
      }
      currentHeading = h2[1].trim();
      continue;
    }
    buffer.push(line);
  }
  if (buffer.length > 0) {
    sections.push({ heading: currentHeading, text: cleanSectionText(buffer.join('\n')) });
  }

  const baseSlug = fileName.replace(/\.md$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const out = [];
  let idx = 0;

  for (const sec of sections) {
    if (!sec.text || sec.text.length < 40) continue;
    idx += 1;
    const truncated = sec.text.length > 560 ? `${sec.text.slice(0, 557)}...` : sec.text;
    const fullTitle =
      sec.heading === '概述' ? docTitle : `${docTitle} · ${sec.heading}`;
    out.push({
      chunkId: `docs-${baseSlug}-${idx}`,
      sourceDoc: `docs/${fileName}`,
      category: inferCategory(fileName, fullTitle, truncated),
      title: fullTitle,
      tags: extractTags(fileName, fullTitle, truncated),
      content: truncated,
    });
    if (idx >= 10) break;
  }

  return out;
}

function generate() {
  const entries = readdirSync(DOCS_DIR, { withFileTypes: true })
    .filter(
      (d) =>
        d.isFile() &&
        d.name.endsWith('.md') &&
        !EXCLUDED_FILE_NAMES.has(d.name),
    )
    .sort((a, b) => a.name.localeCompare(b.name));

  const chunks = [];
  let compiledDocCount = 0;

  for (const entry of entries) {
    const fullPath = path.join(DOCS_DIR, entry.name);
    if (!statSync(fullPath).isFile()) continue;
    const text = readFileSync(fullPath, 'utf8');
    const docChunks = splitMarkdownIntoChunks(entry.name, text);
    if (docChunks.length > 0) {
      compiledDocCount += 1;
      chunks.push(...docChunks);
    }
  }

  const header = `// 由 scripts/generate-agent-knowledge-index.mjs 自动从 docs/ 权威工程规范编译生成，请勿手改。
import type { EditorAgentKnowledgeCategory } from '../shared/editorAgent.ts';

export interface CompiledBuiltinDocChunk {
  chunkId: string;
  sourceDoc: string;
  category: EditorAgentKnowledgeCategory;
  title: string;
  tags: readonly string[];
  content: string;
}

export const COMPILED_BUILTIN_DOCS_COUNT = ${compiledDocCount};

export const COMPILED_BUILTIN_DOC_CHUNKS: readonly CompiledBuiltinDocChunk[] = ${JSON.stringify(
    chunks,
    null,
    2,
  )};
`;

  mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  writeFileSync(OUTPUT_FILE, header, 'utf8');
  console.log(
    `[agent-knowledge] 已编译 ${compiledDocCount} 篇 docs/ 权威规范，生成 ${chunks.length} 条内置知识切片 -> ${path.relative(WORKSPACE_ROOT, OUTPUT_FILE)}`,
  );
}

generate();
