import { sanitizeHtml } from '@/utils/sanitize';

const BLOCK_NUMBER = /(^|[ \t\u00a0])((?:\d{1,2}\.){1,4})(?=[ \t\u00a0]+[А-ЯЁ«„])/gmu;
const DOCUMENT_TITLE = /^(ПОЛИТИКА КОНФИДЕНЦИАЛЬНОСТИ|СОГЛАСИЕ НА ОБРАБОТКУ ПЕРСОНАЛЬНЫХ ДАННЫХ)(?=\s+(?:г\.\s|Настоящ|Москва))/u;
const HEADING = /^(?:\d{1,2}\.\s+)?[А-ЯЁ][А-ЯЁ 0-9«»"–—:(),-]{4,99}$/u;

function isNextClause(previous, candidate) {
  const level = candidate.length - 1;
  if (level > previous.length || !candidate.slice(0, level).every((value, index) => value === previous[index])) return false;
  return candidate[level] === (previous[level] ?? 0) + 1;
}

function splitClauses(line) {
  const boundaries = [];
  let previous;
  for (const match of line.matchAll(BLOCK_NUMBER)) {
    const offset = match.index + match[1].length;
    const number = match[2].slice(0, -1).split('.').map(Number);
    const first = offset === 0 || (number[0] === 1 && number.every(part => part === 1));
    if (previous ? isNextClause(previous, number) : first) {
      previous = number;
      boundaries.push(offset);
    }
  }
  if (boundaries.length < 2) return [line];
  const offsets = [0, ...boundaries, line.length];
  return offsets.slice(0, -1)
    .map((start, index) => line.slice(start, offsets[index + 1]).trim())
    .filter(Boolean);
}

function plainLines(node) {
  const parts = [];
  for (const child of node.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) parts.push(child.textContent);
    else if (child.nodeName === 'BR') parts.push('\n');
    else return null;
  }
  return parts.join('').trim().replace(DOCUMENT_TITLE, '$1\n')
    .split(/[\r\n]+/u).map(line => line.trim()).filter(Boolean).flatMap(splitClauses);
}

function textBlocks(doc, lines) {
  return lines.map(line => {
    const block = doc.createElement(HEADING.test(line) ? 'h2' : 'p');
    block.textContent = line;
    return block;
  });
}

export function formatDataProcessingHtml(value) {
  const safe = sanitizeHtml(value);
  if (!safe) return '';
  const doc = new DOMParser().parseFromString(safe, 'text/html');
  const plain = plainLines(doc.body);
  if (plain?.length) {
    doc.body.replaceChildren(...textBlocks(doc, plain));
    return doc.body.innerHTML;
  }

  for (const paragraph of doc.body.querySelectorAll(':scope > p')) {
    if (paragraph.attributes.length) continue;
    const lines = plainLines(paragraph);
    if (lines && (lines.length > 1 || lines.some(line => HEADING.test(line)))) {
      paragraph.replaceWith(...textBlocks(doc, lines));
    }
  }
  return doc.body.innerHTML;
}
