import { describe, expect, it } from 'vitest';
import { createReportPdfDocument } from '../reportPdf';
import { reportPdfColors } from '../reportPdfLayout';

const table = {
  header: ['Организация', 'Количество заявок', 'Среднее время'],
  rows: [['Техническая служба', 7, '25 мин'], ['Складской комплекс', 4, '16 мин']],
  numericColumns: [false, true, true],
  totalsRow: ['Итого', 11, '21 мин'],
};
const opts = { title: 'Скорость согласования', author: 'Учебный профиль' };

describe('оформление PDF аналитики', () => {
  it('применяет общую шапку, сетку и нумерацию к обычному отчёту', () => {
    const doc = createReportPdfDocument(table, opts);
    const node = doc.content.find(item => item.table);
    expect(doc.pageOrientation).toBe('portrait');
    expect(doc.header(1)).toBeNull();
    expect(doc.header(2).columns[0].text).toContain(opts.title);
    expect(doc.footer(2, 4).columns[0].text).toContain('Строк: 2');
    expect(doc.footer(2, 4).columns[1].text).toBe('2 / 4');
    expect(node.table.headerRows).toBe(1);
    expect(node.table.body[0][0].fillColor).toBe(reportPdfColors.header);
    expect(node.table.body.at(-1)[1]).toMatchObject({ text: '11', alignment: 'right' });
    expect(node.layout.hLineWidth(0, node)).toBeGreaterThan(node.layout.hLineWidth(2, node));
    expect(node.layout.vLineWidth(0, node)).toBeGreaterThan(node.layout.vLineWidth(1, node));
  });

  it('оставляет отчёт о работах альбомным даже при четырёх столбцах', () => {
    const doc = createReportPdfDocument(table, opts, {
      mode: 'list', entity: 'work_applications', columns: [], rows: [],
    });
    expect(doc.info.title).toBe('Проведение работ');
    expect(doc.pageOrientation).toBe('landscape');
    expect(doc.content.find(item => item.table).table.dontBreakRows).toBe(true);
  });

  it('позволяет печатать строку работы с текстом выше страницы', () => {
    const longTable = { ...table, rows: [['Подробное описание\n'.repeat(100), 7, '25 мин']] };
    const doc = createReportPdfDocument(longTable, opts, {
      mode: 'list', entity: 'work_applications', columns: [], rows: [],
    });
    expect(doc.content.find(item => item.table).table.dontBreakRows).toBe(false);
  });
});
