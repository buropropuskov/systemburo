import { formatMoscowDateTime } from './serverTime';

export const reportPdfColors = {
  ink: '#1B2540', accent: '#484FBC', muted: '#525C6C',
  header: '#E6E8F9', stripe: '#F8F9FC', totals: '#F1F2FD', line: '#A8B0C0', frame: '#78849C',
};

// Ширина листа A4 за вычетом полей слева и справа, в пунктах.
export const reportPdfContentWidth = { portrait: 547, landscape: 794 };

export function reportPdfLayout({
  title, period, periodTitle, orientation, author, rowCount, content,
}) {
  const { ink, muted, accent } = reportPdfColors;
  const generated = formatMoscowDateTime();
  const footerLabel = [
    'Сформировано ' + generated,
    author,
    rowCount === undefined ? '' : 'Строк: ' + rowCount,
  ].filter(Boolean).join('   ·   ');
  return {
    info: { title },
    pageSize: 'A4',
    pageOrientation: orientation,
    pageMargins: [24, 38, 24, 32],
    defaultStyle: { font: 'Roboto', fontSize: 9, color: ink },
    header: page => page === 1 ? null : {
      margin: [24, 14, 24, 0], columns: [
        { text: 'Бюро пропусков   /   ' + title, bold: true },
        { text: period, alignment: 'right', color: muted },
      ],
    },
    footer: (page, pages) => ({
      margin: [24, 4, 24, 0], columns: [
        { text: footerLabel, color: muted, fontSize: 8 },
        { text: page + ' / ' + pages, bold: true, width: 'auto' },
      ],
    }),
    content: [
      { text: 'БЮРО ПРОПУСКОВ', bold: true, characterSpacing: 1, color: accent },
      { canvas: [{ type: 'line', x1: 0, x2: reportPdfContentWidth[orientation] - 1, y1: 0, y2: 0, lineWidth: 1.4, lineColor: accent }], margin: [0, 7, 0, 12] },
      { columns: [
        { text: title, fontSize: 25, bold: true, width: '*' },
        { width: 'auto', stack: [{ text: periodTitle, color: muted }, { text: period, bold: true, color: accent, margin: [0, 3, 0, 0] }] },
      ], margin: [0, 0, 0, 12] },
      ...content,
    ],
  };
}
