import { sanitizeHtml } from '@/utils/sanitize.js';
import { getDemo } from './onboardingDemo';

export function showsDemo(step) { return Boolean(step?.demo) && !step?.element; }

/** Dynamic values and static demo assets use the same sanitized content on all layouts. */
export function fillDynamic(text, dynamic) {
  if (!text || !dynamic) return text;
  return Object.entries(dynamic).reduce((acc, [key, selector]) => {
    const value = document.querySelector(selector)?.textContent?.trim();
    return acc.replaceAll(`{${key}}`, value || 'выбранный');
  }, text);
}

export function buildPopoverHtml(step) {
  let html = fillDynamic(step.description || '', step.dynamic);
  const demo = showsDemo(step) ? getDemo(step.demo) : null;
  if (demo) {
    const caption = demo.caption
      ? `<figcaption class="ob-popover__demo-caption">${demo.caption}</figcaption>` : '';
    html += `<figure class="ob-popover__demo"><img class="ob-popover__demo-img" src="${demo.src}" width="${demo.width}" height="${demo.height}" alt="${demo.alt}" />${caption}</figure>`;
  }
  return sanitizeHtml(html);
}

/** Сдержанное празднование финала: галочка в круге (scale-in через CSS). */
export function buildCelebrate() {
  const wrap = document.createElement('div');
  wrap.className = 'ob-popover__celebrate';
  const circle = document.createElement('div');
  circle.className = 'ob-popover__check';
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('width', '26');
  icon.setAttribute('height', '26');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  const check = document.createElementNS(ns, 'path');
  check.setAttribute('d', 'M5 12.5l4.5 4.5L19 7');
  check.setAttribute('stroke', 'currentColor');
  check.setAttribute('stroke-width', '2.6');
  check.setAttribute('stroke-linecap', 'round');
  check.setAttribute('stroke-linejoin', 'round');
  icon.appendChild(check);
  circle.appendChild(icon);
  wrap.appendChild(circle);
  return wrap;
}
