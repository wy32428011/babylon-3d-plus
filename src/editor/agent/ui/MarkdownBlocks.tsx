import { Fragment, type ReactNode } from 'react';

/** 将行内 `code` 与 **bold** 安全解析为纯 React 节点，绝不使用 dangerouslySetInnerHTML。 */
function renderInlineTokens(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const tokenRegex = /(`[^`\n]+`|\*\*[^*\n]+\*\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(<Fragment key={`t-${key++}`}>{text.slice(lastIndex, match.index)}</Fragment>);
    }
    const token = match[0];
    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code key={`c-${key++}`} style={{
          padding: '1px 5px',
          borderRadius: 4,
          background: 'rgb(15 23 36 / 75%)',
          border: '1px solid rgb(148 179 219 / 22%)',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          fontSize: '0.92em',
          color: '#7dd3fc',
        }}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={`b-${key++}`}>{token.slice(2, -2)}</strong>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(<Fragment key={`t-${key}`}>{text.slice(lastIndex)}</Fragment>);
  }
  return nodes;
}

/** 轻量级纯 React Markdown 内容块渲染器（支持围栏代码块、标题、无序/有序列表与段落）。 */
export function MarkdownBlocks({ content }: { content: string }) {
  if (!content) return null;

  const segments = content.split(/(```[\s\S]*?```)/g);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, lineHeight: 1.58, wordBreak: 'break-word' }}>
      {segments.map((segment, segIdx) => {
        if (segment.startsWith('```') && segment.endsWith('```')) {
          const inner = segment.slice(3, -3);
          const firstNewLine = inner.indexOf('\n');
          const codeBody = firstNewLine >= 0 ? inner.slice(firstNewLine + 1) : inner;
          return (
            <pre
              key={`code-${segIdx}`}
              style={{
                margin: '4px 0',
                padding: '8px 10px',
                borderRadius: 6,
                background: 'rgb(10 15 24 / 88%)',
                border: '1px solid rgb(148 179 219 / 20%)',
                overflowX: 'auto',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
                fontSize: 12,
                color: '#dbeafe',
              }}
            >
              <code>{codeBody.replace(/\n$/, '')}</code>
            </pre>
          );
        }

        const lines = segment.split(/\r?\n/);
        const blocks: ReactNode[] = [];
        let listItems: string[] = [];

        const flushList = (flushKey: string) => {
          if (!listItems.length) return;
          blocks.push(
            <ul
              key={flushKey}
              style={{ margin: '2px 0', paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 3 }}
            >
              {listItems.map((item, idx) => (
                <li key={idx}>{renderInlineTokens(item)}</li>
              ))}
            </ul>,
          );
          listItems = [];
        };

        lines.forEach((rawLine, lineIdx) => {
          const trimmed = rawLine.trim();
          if (!trimmed) {
            flushList(`ul-${segIdx}-${lineIdx}`);
            return;
          }
          const bulletMatch = trimmed.match(/^(?:[-*•]|\d+\.)\s+(.+)$/);
          if (bulletMatch) {
            listItems.push(bulletMatch[1]);
            return;
          }
          flushList(`ul-${segIdx}-${lineIdx}`);
          const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
          if (headingMatch) {
            blocks.push(
              <div
                key={`h-${segIdx}-${lineIdx}`}
                style={{ fontWeight: 700, color: '#f0f7ff', marginTop: 4 }}
              >
                {renderInlineTokens(headingMatch[2])}
              </div>,
            );
            return;
          }
          const quoteMatch = trimmed.match(/^>\s+(.+)$/);
          if (quoteMatch) {
            blocks.push(
              <blockquote
                key={`q-${segIdx}-${lineIdx}`}
                style={{
                  margin: '2px 0',
                  padding: '5px 9px',
                  borderLeft: '2.5px solid #38bdf8',
                  borderRadius: '0 6px 6px 0',
                  background: 'rgb(14 116 144 / 16%)',
                  color: '#bae6fd',
                  fontSize: '0.95em',
                }}
              >
                {renderInlineTokens(quoteMatch[1])}
              </blockquote>,
            );
            return;
          }
          blocks.push(
            <p key={`p-${segIdx}-${lineIdx}`} style={{ margin: 0 }}>
              {renderInlineTokens(rawLine)}
            </p>,
          );
        });

        flushList(`ul-${segIdx}-end`);
        return <Fragment key={`seg-${segIdx}`}>{blocks}</Fragment>;
      })}
    </div>
  );
}
