import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import ExcelJS from 'exceljs';
import XlsxViewer from '../XlsxViewer.vue';
import { imageAnchor, imageStyle, positionImages } from '../xlsxImages';

const start = { nativeCol: 5, nativeRow: 1, nativeColOff: 279026, nativeRowOff: 153521 };
const end = { nativeCol: 6, nativeRow: 3, nativeColOff: 559213, nativeRowOff: 181450 };
const tl = imageAnchor(start, 8, 10);
const br = imageAnchor(end, 8, 10);

describe('XlsxViewer — рисунки на сетке', () => {
  it('учитывает оба угла и их смещения в EMU независимо от режима переноса в Excel', () => {
    const style = imageStyle({ tl, br }, col => [400, 496][col - 5], row => [38, 58, 78][row - 1]);
    expect(parseFloat(style.left)).toBeCloseTo(429.294, 2);
    expect(parseFloat(style.top)).toBeCloseTo(54.118, 2);
    expect(parseFloat(style.width)).toBeCloseTo(125.416, 2);
    expect(parseFloat(style.height)).toBeCloseTo(42.932, 2);
  });

  it('вычисляет начало за пределами виртуального окна и конец в видимой части таблицы', () => {
    const rect = (left, top) => ({ getBoundingClientRect: () => ({ left, top }) });
    const table = {
      ...rect(-35, -90),
      tHead: { rows: [{ cells: Array.from({ length: 8 }, (_, i) => rect(i * 80 - 35, 0)) }] },
      tBodies: [{ ...rect(0, -72), rows: [rect(0, -72), rect(0, 8)] }],
    };
    const sheet = {
      offsets: [0, 24, 48, 80],
      imageMap: new Map([[0, { tl: { ...tl, x: 2, y: 1 }, br: { ...br, x: 5, y: 6 } }]]),
    };
    const [image] = positionImages(table, sheet, { before: 80, rows: [{ num: 4 }] });
    expect(image.style).toEqual({ left: '482px', top: '43px', width: '83px', height: '61px' });
  });

  it('пропускает перевёрнутые и недопустимые границы, не подставляет размер исходной картинки', () => {
    const coord = n => n * 100;
    expect(imageStyle({ tl: br, br: tl }, coord, coord)).toBeNull();
    expect(imageStyle({ tl, ext: { width: Infinity, height: 1 } }, coord, coord)).toBeNull();
    expect(imageAnchor(start, 5, 10)).toBeNull();
    expect(imageAnchor({ ...start, nativeRow: -1 }, 8, 10)).toBeNull();
  });

  it('оставляет только встроенные PNG и JPEG и ограничивает количество рисунков', () => {
    const image = { imageId: 0, range: { tl: start, br: end } };
    const wb = { getImage: () => ({ extension: 'png', buffer: new TextEncoder().encode('<svg/>') }) };
    const wrapper = mount(XlsxViewer);
    expect(wrapper.vm.parseImages({ getImages: () => [image] }, wb).size).toBe(0);
    expect(() => wrapper.vm.parseImages({ getImages: () => Array(65).fill(image) }, wb)).toThrow(RangeError);
    wrapper.unmount();
  });

  it('сохраняет явный размер на пустых ячейках, рисует вне таблицы и убирает рисунок на другом листе', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Бланк');
    const id = wb.addImage({
      extension: 'png',
      base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
    });
    ws.addImage(id, { tl: start, ext: { width: 126, height: 43 } });
    wb.addWorksheet('Другой').getCell('A1').value = 'Текст';
    const wrapper = mount(XlsxViewer, { props: { readOnly: true } });
    await wrapper.vm.parseWorkbook(Uint8Array.from(await wb.xlsx.writeBuffer()).buffer);
    const img = wrapper.get('.xv-table-wrap > img').element;
    expect(img.style.width).toBe('126px');
    expect(img.style.height).toBe('43px');
    expect(wrapper.find('td img').exists()).toBe(false);
    const cell = wrapper.get('[data-cell-ref="F2"]');
    await cell.trigger('click');
    expect(wrapper.emitted('cell-click')).toBeUndefined();
    await wrapper.setProps({ readOnly: false });
    await cell.trigger('click');
    expect(wrapper.emitted('cell-click')).toHaveLength(1);
    await wrapper.get('.xv-tab:last-child').trigger('click');
    await wrapper.vm.$nextTick();
    expect(wrapper.find('img').exists()).toBe(false);
    wrapper.unmount();
  });
});
