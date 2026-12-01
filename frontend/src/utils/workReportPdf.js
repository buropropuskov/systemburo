import { getAttachmentTimePeriod } from './attachmentTimePeriod';
import { periodLabel } from './reportTable';
import { pluralRu } from './entityCount';
import { reportPdfColors, reportPdfLayout } from './reportPdfLayout';
import { workSnapshotLabel } from './workReportScope';

function summary(result) {
  const keys = new Set(result.columns.map(column => column.key));
  if (!keys.has('number')) return [];
  const numbers = new Set();
  const nights = new Set();
  for (const row of result.rows) {
    if (!row.number) continue;
    numbers.add(row.number);
    const [from, to] = String(row.work_time || '').split(' - ');
    const period = getAttachmentTimePeriod(from, to);
    if (period === 'night' || period === 'mixed') nights.add(row.number);
  }
  const counts = [[pluralRu(numbers.size, ['заявка', 'заявки', 'заявок']), numbers.size]];
  if (keys.has('work_time')) counts.push([pluralRu(nights.size, ['ночная заявка', 'ночные заявки', 'ночных заявок']), nights.size]);
  return [{
    table: { widths: counts.map(() => '*'), body: [counts.map(([label, value]) => ({
      text: [{ text: String(value) + '   ', fontSize: 16, bold: true }, { text: label, fontSize: 9 }],
      fillColor: reportPdfColors.totals, margin: [8, 4, 0, 4],
    }))] },
    layout: 'noBorders', margin: [0, 0, 0, 12],
  }];
}

export function workReportDocument(result, table, opts, tableNode) {
  return reportPdfLayout({
    title: 'Проведение работ',
    period: workSnapshotLabel(result) || periodLabel(opts, table),
    periodTitle: result.work_scope ? 'По состоянию на' : 'Период подачи заявок',
    orientation: 'landscape',
    author: opts.author,
    content: [...summary(result), tableNode],
  });
}
