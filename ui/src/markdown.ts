/**
 * Copyright 2026 Daniela Petruzalek
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

function escapeHtml(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  return /^https?:\/\/[^\s<>"]+$/i.test(trimmed);
}

/**
 * Renders inline Markdown syntax (code spans, links, bold, italic) on an
 * already-escaped or raw single-line string in a strictly XSS-safe manner.
 */
function renderInline(raw: string): string {
  // 1. Protect inline code spans first so markers inside backticks stay literal.
  const codeSpans: string[] = [];
  let text = raw.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code>${escapeHtml(code)}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // 2. Escape remaining HTML before applying formatting.
  text = escapeHtml(text);

  // 3. Links: [label](url) — strictly http:// or https:// only.
  text = text.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, label: string, url: string) => {
    const unescapedUrl = url.replace(/&amp;/g, '&');
    if (!isSafeHttpUrl(unescapedUrl)) {
      return `${label} (${url})`;
    }
    return `<a href="${escapeHtml(unescapedUrl)}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });

  // 4. Bold (**text** or __text__)
  text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');

  // 5. Italic (*text* or _text_)
  text = text.replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');
  text = text.replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1<em>$2</em>');

  // 6. Restore inline code spans.
  text = text.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] || '');
  return text;
}

/**
 * Renders a safe, clean subset of Markdown (headings, paragraphs, bullet lists,
 * ordered lists, blockquotes, bold, italic, inline code, and http(s) links)
 * into sanitized HTML for Ghostwriter's Node Inspector Read view.
 */
export function renderSafeMarkdown(markdown: string): string {
  const src = String(markdown || '').replace(/\r\n?/g, '\n').trim();
  if (!src) return '';

  const lines = src.split('\n');
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }

    // Heading (# / ## / ###)
    const headingMatch = line.match(/^\s*(#{1,3})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const tag = level === 1 ? 'h3' : level === 2 ? 'h4' : 'h5';
      out.push(`<${tag}>${renderInline(headingMatch[2].trim())}</${tag}>`);
      i++;
      continue;
    }

    // Blockquote (> ...)
    if (/^\s*>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quoteLines.push(renderInline(lines[i].replace(/^\s*>\s?/, '')));
        i++;
      }
      out.push(`<blockquote>${quoteLines.join('<br/>')}</blockquote>`);
      continue;
    }

    // Unordered list (- or * )
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*[-*]\s+/, '').trim())}</li>`);
        i++;
      }
      out.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    // Ordered list (1. ...)
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(`<li>${renderInline(lines[i].replace(/^\s*\d+\.\s+/, '').trim())}</li>`);
        i++;
      }
      out.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    // Paragraph (consecutive non-empty plain lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^\s*(#{1,3})\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(renderInline(lines[i].trim()));
      i++;
    }
    out.push(`<p>${paraLines.join('<br/>')}</p>`);
  }

  return out.join('');
}

/**
 * Strips raw Markdown syntax (`**`, `__`, `` ` ``, `#`, links, list/quote markers)
 * into clean single-line plain text for canvas card body previews.
 */
export function stripMarkdownForPreview(markdown: string): string {
  const src = String(markdown || '').replace(/\r\n?/g, '\n').trim();
  if (!src) return '';
  return src
    // [label](url) -> label
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1')
    // inline code `foo` -> foo
    .replace(/`([^`\n]+)`/g, '$1')
    // headings, blockquotes, list prefixes at line starts
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+\.\s+)/gm, '')
    // bold / italic markers
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/__([^_\n]+)__/g, '$1')
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=$|[\s).,!?:;])/g, '$1$2')
    .replace(/(^|[\s(])_([^_\n]+)_(?=$|[\s).,!?:;])/g, '$1$2')
    // collapse newlines & extra spaces
    .replace(/\s+/g, ' ')
    .trim();
}
