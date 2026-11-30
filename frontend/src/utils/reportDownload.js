/** Общие имена отчётов и скачивание сформированных файлов. */
import { formatMoscowDateTime } from '@/utils/serverTime';

export function exportFilename(parts, formattedDateTime, extension) {
  const names = parts.map(part => Array.from(String(part ?? '')
    .replace(/[\\/:"*?<>|\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[. ]+|[. ]+$/g, ''))
    .slice(0, 70).join('').trim()).filter(Boolean);
  const [date, time] = formattedDateTime.split(' ');
  const stamp = time ? date + '_' + time.replace(/:/g, '-') : date;
  return [...names, stamp].join('_') + '.' + extension;
}

export function downloadFileName(opts, ext) {
  const title = (opts.title || 'аналитика')
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_-]+/gu, '')
    .replace(/_{2,}/g, '_')
    .replace(/^_|_$/g, '');
  const stamp = formatMoscowDateTime().replaceAll('.', '-');
  return exportFilename(['Отчёт', title || 'аналитика'], stamp, ext);
}

export function downloadBlob(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.download = filename;
  a.href = url;
  // Без attach в DOM Firefox/Safari не запускают скачивание по click().
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.URL.revokeObjectURL(url);
}
