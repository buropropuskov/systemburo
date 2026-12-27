import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import XlsxViewer from '../XlsxViewer.vue';

const core = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
const marker = 'systemburo:ua=1:tpl=2:rows=15';

async function blank(properties, cell = 'B2') {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('Работы');
  sheet.getCell(cell).value = 'Вид работ';
  sheet.mergeCells('B2:D2');
  book.addWorksheet('systemburo_mark', { state: 'veryHidden' }).getCell('A1').value = marker;
  const zip = await JSZip.loadAsync(await book.xlsx.writeBuffer());
  if (properties === null) zip.remove('docProps/core.xml');
  else zip.file('docProps/core.xml', properties);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

const noPrefix = `<coreProperties xmlns="${core}"><lastModifiedBy>test</lastModifiedBy><category>${marker}</category></coreProperties>`;

describe('XlsxViewer — свойства бланка', () => {
  it.each([
    ['стандартный префикс', `<cp:coreProperties xmlns:cp="${core}"><cp:lastModifiedBy>test</cp:lastModifiedBy></cp:coreProperties>`],
    ['пространство имён книги по умолчанию', noPrefix],
    ['отдельное объявление в поле', `<cp:coreProperties xmlns:cp="${core}"><lastModifiedBy xmlns="${core}">test</lastModifiedBy></cp:coreProperties>`],
    ['другой префикс', `<p:coreProperties xmlns:p="${core}"><p:category>${marker}</p:category></p:coreProperties>`],
    ['без служебных свойств', null],
  ])('открывает бланк для чтения и привязок — %s', async (_, properties) => {
    const data = await blank(properties);
    const original = data.slice(0);
    const wrapper = mount(XlsxViewer, { props: {
      readOnly: true, mappings: [{ cell_ref: 'B2', fieldLabel: 'Наименование работ' }],
    } });
    try {
      await wrapper.vm.parseWorkbook(data);
      expect(wrapper.emitted('failed')).toBeUndefined();
      expect(wrapper.emitted('ready')).toHaveLength(1);
      const cell = wrapper.get('[data-cell-ref="B2"]');
      expect(cell.text()).toContain('Вид работ');
      expect(cell.attributes('colspan')).toBe('3');
      await cell.trigger('click');
      expect(wrapper.emitted('cell-click')).toBeUndefined();
      await wrapper.setProps({ readOnly: false, firstSheetOnly: true });
      const mapped = wrapper.get('[data-cell-ref="B2"]');
      expect(mapped.get('.xv-mapped-badge').text()).toContain('Наименование работ');
      await mapped.trigger('click');
      expect(wrapper.emitted('cell-click')).toEqual([['B2']]);
      expect(new Uint8Array(data)).toEqual(new Uint8Array(original));
    } finally {
      wrapper.unmount();
    }
  });

  it('проверяет границы листа и при нестандартной записи свойств', async () => {
    const wrapper = mount(XlsxViewer);
    try {
      await wrapper.vm.parseWorkbook(await blank(noPrefix, 'B10001'));
      expect(wrapper.emitted('failed')[0][0]).toContain('10 000');
      expect(wrapper.emitted('ready')).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });

  it('учитывает свойства в лимите числа файлов до подготовки копии', async () => {
    const zip = await JSZip.loadAsync(await blank(noPrefix));
    const count = Object.values(zip.files).filter(file => !file.dir).length;
    for (let n = count; n < 513; n++) zip.file(`part${n}.txt`, 'x');
    const wrapper = mount(XlsxViewer);
    try {
      await wrapper.vm.parseWorkbook(await zip.generateAsync({ type: 'arraybuffer' }));
      expect(wrapper.emitted('failed')[0][0]).toContain('слишком сложная');
      expect(wrapper.emitted('ready')).toBeUndefined();
    } finally {
      wrapper.unmount();
    }
  });
});
