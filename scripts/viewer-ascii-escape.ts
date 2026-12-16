import ts from 'typescript';

function escapeUtf16CodeUnits(raw: string): string {
  let result = '';
  let lastIndex = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x80) continue;
    if (i > lastIndex) result += raw.slice(lastIndex, i);
    result += `\\u${code.toString(16).padStart(4, '0')}`;
    lastIndex = i + 1;
  }
  if (lastIndex === 0) return raw;
  return lastIndex < raw.length ? result + raw.slice(lastIndex) : result;
}

function escapeUnicodeCodePoints(raw: string, useBraceForAstral: boolean): string {
  let result = '';
  let lastIndex = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x80) continue;
    if (i > lastIndex) result += raw.slice(lastIndex, i);
    if (useBraceForAstral && code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      const next = raw.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        result += `\\u{${cp.toString(16)}}`;
        i += 1;
        lastIndex = i + 1;
        continue;
      }
    }
    result += `\\u${code.toString(16).padStart(4, '0')}`;
    lastIndex = i + 1;
  }
  if (lastIndex === 0) return raw;
  return lastIndex < raw.length ? result + raw.slice(lastIndex) : result;
}

function escapeRegexLiteral(raw: string): string {
  const lastSlash = raw.lastIndexOf('/');
  if (lastSlash <= 0) return raw;
  const pattern = raw.slice(0, lastSlash + 1);
  const flags = raw.slice(lastSlash + 1);
  const unicodeAware = flags.includes('u') || flags.includes('v');
  return escapeUnicodeCodePoints(pattern, unicodeAware) + flags;
}

/**
 * 基于 TypeScript 官方语法解析器（AST）将 JS chunk 中的非 ASCII 字符串、模板字面量、
 * 正则表达式与标识符/中文对象键安全转义为纯 ASCII（\uXXXX），确保在缺失 charset=utf-8 的旧版代理下
 * 既零乱码又零 SyntaxError，且完全消除手写正则/模板词法状态机的失步风险。
 */
export function escapeJsChunkNonAsciiLiterals(code: string): string {
  // 纯 ASCII 快速路径，零解析开销直接返回。
  let hasNonAscii = false;
  for (let i = 0; i < code.length; i += 1) {
    if (code.charCodeAt(i) >= 0x80) {
      hasNonAscii = true;
      break;
    }
  }
  if (!hasNonAscii) return code;

  const sourceFile = ts.createSourceFile('viewer-chunk.js', code, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const replacements: Array<{ start: number; end: number; text: string }> = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node)
      || ts.isNoSubstitutionTemplateLiteral(node)
      || ts.isTemplateHead(node)
      || ts.isTemplateMiddle(node)
      || ts.isTemplateTail(node)
    ) {
      const start = node.getStart(sourceFile);
      const end = node.end;
      const raw = code.slice(start, end);
      const escaped = escapeUtf16CodeUnits(raw);
      if (escaped !== raw) replacements.push({ start, end, text: escaped });
      return;
    }
    if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
      const start = node.getStart(sourceFile);
      const end = node.end;
      const raw = code.slice(start, end);
      const escaped = escapeUnicodeCodePoints(raw, true);
      if (escaped !== raw) replacements.push({ start, end, text: escaped });
      return;
    }
    if (ts.isRegularExpressionLiteral(node)) {
      const start = node.getStart(sourceFile);
      const end = node.end;
      const raw = code.slice(start, end);
      const escaped = escapeRegexLiteral(raw);
      if (escaped !== raw) replacements.push({ start, end, text: escaped });
      return;
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  if (replacements.length === 0) return code;
  replacements.sort((a, b) => a.start - b.start);

  let result = '';
  let cursor = 0;
  for (const item of replacements) {
    if (item.start < cursor) continue;
    if (item.start > cursor) result += code.slice(cursor, item.start);
    result += item.text;
    cursor = item.end;
  }
  return cursor < code.length ? result + code.slice(cursor) : result;
}
