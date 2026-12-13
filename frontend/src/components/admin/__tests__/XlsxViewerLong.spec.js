import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ExcelJS from 'exceljs';
import XlsxViewer from '../XlsxViewer.vue';

async function workbookBytes(fill) {
  const wb = new ExcelJS.Workbook();
  fill(wb.addWorksheet('Бланк'), wb);
  return Uint8Array.from(await wb.xlsx.writeBuffer()).buffer;
}

describe('XlsxViewer — просмотр книги целиком', () => {
  it('показывает продолжение, подписи и правый край, выделяет границы и оставляет текст текстом', async () => {
    const data = await workbookBytes(ws => {
      ws.getCell('A1').value = '<img src="bad">';
      ws.getCell('B101').value = 'Продолжение';
      ws.getCell('AE126').value = 'Подпись';
      ws.mergeCells('B101:C102');
    });
    const wrapper = mount(XlsxViewer, { props: { highlight: { start: 101, end: 102 }, readOnly: true } });
    await wrapper.vm.parseWorkbook(data);
    expect(wrapper.emitted('ready')).toHaveLength(1);
    expect(wrapper.find('img').exists()).toBe(false);
    expect(wrapper.get('[data-cell-ref="A1"]').text()).toContain('<img src="bad">');
    expect(wrapper.get('[data-cell-ref="AE126"]').text()).toBe('Подпись');
    expect(wrapper.findAll('.xv-highlight .xv-row-header').map(el => el.text())).toEqual(['101', '102']);
    const cell = wrapper.get('[data-cell-ref="B101"]');
    expect(cell.attributes('rowspan')).toBe('2');
    await cell.trigger('click');
    expect(wrapper.emitted('cell-click')).toBeUndefined();
    await wrapper.setProps({ readOnly: false });
    await cell.trigger('click');
    expect(wrapper.emitted('cell-click')).toEqual([['B101']]);
    wrapper.unmount();
  });

  it('показывает выбор листов только вне режима привязок к первому листу', async () => {
    const data = await workbookBytes((ws, wb) => {
      ws.getCell('A1').value = 'Начало';
      wb.addWorksheet('Уточнения').getCell('A1').value = 'Дополнение';
    });
    const wrapper = mount(XlsxViewer, { props: { firstSheetOnly: true } });
    await wrapper.vm.parseWorkbook(data);
    expect(wrapper.text()).toContain('только на первом листе');
    expect(wrapper.find('.xv-tab').exists()).toBe(false);
    await wrapper.setProps({ firstSheetOnly: false });
    await wrapper.findAll('.xv-tab')[1].trigger('click');
    expect(wrapper.text()).toContain('Дополнение');
    await wrapper.setProps({ firstSheetOnly: true });
    expect(wrapper.text()).toContain('Начало');
    wrapper.unmount();
  });

  it('переходит к последней ячейке разреженного листа без создания всей сетки', async () => {
    const data = await workbookBytes(ws => {
      ws.getCell('A1').value = 'Начало';
      ws.getCell('IV10000').value = 'Конец';
    });
    const wrapper = mount(XlsxViewer);
    await wrapper.vm.parseWorkbook(data);
    expect(wrapper.find('[data-cell-ref="IV10000"]').exists()).toBe(false);
    expect(await wrapper.vm.scrollToCell('IV10000')).toBe(true);
    expect(wrapper.get('[data-cell-ref="IV10000"]').text()).toBe('Конец');
    expect(wrapper.findAll('.xv-row-header').length).toBeLessThan(100);
    expect(await wrapper.vm.scrollToCell('IW10000')).toBe(false);
    wrapper.unmount();
  }, 15000);

  it('явно отклоняет слишком большой или повреждённый файл и не показывает старый лист', async () => {
    const data = await workbookBytes(ws => { ws.getCell('A10001').value = 'Вне ограничения'; });
    const wrapper = mount(XlsxViewer);
    await wrapper.vm.parseWorkbook(data);
    expect(wrapper.emitted('failed')[0][0]).toContain('10 000');
    await wrapper.vm.parseWorkbook(new ArrayBuffer(1));
    expect(wrapper.emitted('failed')).toHaveLength(2);
    expect(wrapper.emitted('ready')).toBeUndefined();
    expect(wrapper.find('.xv-table').exists()).toBe(false);
    wrapper.unmount();
  });

  it('не выводит внешние картинки или активное содержимое и игнорирует устаревшие ответы', async () => {
    const wrapper = mount(XlsxViewer);
    const images = wrapper.vm.parseImages(
      { getImages: () => [{ imageId: 0, range: { tl: { col: 0, row: 0 } } }] },
      { getImage: () => ({ extension: 'png', buffer: new TextEncoder().encode('<svg/>') }) },
    );
    expect(images.size).toBe(0);
    const old = wrapper.vm.parseWorkbook(await workbookBytes(ws => { ws.getCell('A1').value = 'Раньше'; }));
    await wrapper.vm.parseWorkbook(null);
    await old;
    expect(wrapper.emitted('ready')).toBeUndefined();
    expect(wrapper.text()).not.toContain('Раньше');
    wrapper.unmount();
  });
});
