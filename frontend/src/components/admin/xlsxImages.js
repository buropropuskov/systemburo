// DrawingML хранит смещения в EMU (914400 на дюйм). Дробные tl.col / tl.row
// ExcelJS вычисляет по своей шкале и обрезает до границы ячейки.
const EMU_PER_PIXEL = 914400 / 96;

export function imageAnchor(anchor, maxCols, maxRows) {
  if (!anchor) return null;
  const { nativeCol: col, nativeRow: row, nativeColOff: x = 0, nativeRowOff: y = 0 } = anchor;
  if (![col, row, x, y].every(Number.isSafeInteger) ||
      col < 0 || col >= maxCols || row < 0 || row >= maxRows) return null;
  return { col, row, x: x / EMU_PER_PIXEL, y: y / EMU_PER_PIXEL };
}

export function imageStyle({ tl, br, ext }, columnLeft, rowTop) {
  const left = columnLeft(tl.col) + tl.x;
  const top = rowTop(tl.row) + tl.y;
  const width = br ? columnLeft(br.col) + br.x - left : ext?.width;
  const height = br ? rowTop(br.row) + br.y - top : ext?.height;
  // Не разворачиваем повреждённую привязку и не подменяем её размером файла.
  if (![left, top, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' };
}

// Считаем от начала таблицы, а не от окна браузера. Прокрутка не меняет
// координаты; для строк вне виртуального окна используем ту же шкалу, что у проставок.
export function positionImages(table, sheet, windowRows) {
  const origin = table.getBoundingClientRect();
  const columns = table.tHead.rows[0].cells;
  const body = table.tBodies[0];
  const first = windowRows.rows[0]?.num - 1;
  const columnLeft = col => columns[col + 1].getBoundingClientRect().left - origin.left;
  const rowTop = row => {
    const index = row - first;
    if (index >= 0 && index < windowRows.rows.length) {
      return body.rows[index + Number(!!windowRows.before)].getBoundingClientRect().top - origin.top;
    }
    return body.getBoundingClientRect().top - origin.top + sheet.offsets[row];
  };
  const result = [];
  for (const [id, image] of sheet.imageMap) {
    const style = imageStyle(image, columnLeft, rowTop);
    if (style) result.push({ id, src: image.src, style });
  }
  return result;
}
