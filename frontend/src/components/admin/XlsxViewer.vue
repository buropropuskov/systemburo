<template>
  <div
    class="xlsx-viewer"
    :class="{ loading, 'xv-read-only': readOnly }"
  >
    <div
      v-if="loading"
      class="xv-loading"
    >
      <span>Загрузка превью...</span>
    </div>
    <div
      v-else-if="error"
      class="xv-error"
    >
      {{ error }}
    </div>
    <div
      v-else-if="sheets.length"
      class="xv-content"
    >
      <div
        v-if="firstSheetOnly && sheets.length > 1"
        class="xv-notice"
      >
        В книге несколько листов. Привязки доступны только на первом листе «{{ currentSheet.name }}».
      </div>
      <div
        v-else-if="sheets.length > 1"
        class="xv-tabs"
      >
        <button
          v-for="(sheet, idx) in sheets"
          :key="idx"
          type="button"
          class="xv-tab"
          :class="{ active: activeSheet === idx }"
          @click="switchSheet(idx)"
        >
          {{ sheet.name }}
        </button>
      </div>
      <!-- data-theme="light" - светлый островок на область листа: цвета шрифта,
           заливок и рамок приходят из самого xlsx литералами (чёрные рамки,
           тёмный текст), они рассчитаны на белую бумагу. Рамка вьюера и
           закладки листов остаются в выбранной теме. -->
      <div
        :key="'sheet-' + activeSheet"
        ref="viewport"
        class="xv-table-wrap"
        :class="{ 'xv-virtual': currentSheet.virtual }"
        data-theme="light"
        @scroll.passive="updateWindow"
      >
        <table
          ref="table"
          class="xv-table"
          :style="{ tableLayout: 'fixed', width: currentSheet.tableWidth + 'px' }"
        >
          <colgroup>
            <col class="xv-col-num">
            <col
              v-for="cw in currentSheet.colWidths"
              :key="cw.letter"
              :style="{ width: cw.width + 'px' }"
            >
          </colgroup>
          <thead>
            <tr>
              <th class="xv-corner" />
              <th
                v-for="col in currentSheet.cols"
                :key="col"
                class="xv-col-header"
              >
                {{ col }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-if="rowWindow.before"
              class="xv-spacer"
              aria-hidden="true"
            >
              <td
                :colspan="currentSheet.cols.length + 1"
                :style="{ height: rowWindow.before + 'px' }"
              />
            </tr>
            <tr
              v-for="row in rowWindow.rows"
              :key="row.num"
              :class="{ 'xv-highlight': highlight && row.num >= highlight.start && row.num <= highlight.end }"
              :style="row.height ? { height: row.height + 'px' } : {}"
            >
              <td class="xv-row-header">
                {{ row.num }}
              </td>
              <td
                v-for="cell in row.cells"
                :key="cell.ref"
                :data-cell-ref="cell.ref"
                :data-tooltip="cellTooltip(cell.ref)"
                class="xv-cell"
                :class="{
                  selected: selectedCell === cell.ref,
                  mapped: mappedCells.has(cell.ref),
                  'has-value': cell.value,
                }"
                :style="cellStyle(cell)"
                :colspan="cell.colspan || 1"
                :rowspan="cell.rowspan || 1"
                @click="onCellClick(cell)"
                @mouseenter="$emit('cell-hover', cell.ref)"
                @mouseleave="$emit('cell-hover', '')"
              >
                <span class="xv-cell-text">{{ cell.display }}</span>
                <span
                  v-if="mappedCells.has(cell.ref)"
                  class="xv-mapped-badge"
                  :class="{ 'xv-mapped-badge--multi': mappedCells.get(cell.ref).length > 1 }"
                >
                  <span
                    v-for="(label, i) in mappedCells.get(cell.ref)"
                    :key="i"
                    class="xv-mapped-part"
                  >
                    <span
                      v-if="mappedCells.get(cell.ref).length > 1"
                      class="xv-mapped-order"
                    >{{ i + 1 }}</span>{{ label }}
                  </span>
                </span>
              </td>
            </tr>
            <tr
              v-if="rowWindow.after"
              class="xv-spacer"
              aria-hidden="true"
            >
              <td
                :colspan="currentSheet.cols.length + 1"
                :style="{ height: rowWindow.after + 'px' }"
              />
            </tr>
          </tbody>
        </table>
        <img
          v-for="img in placedImages"
          :key="img.id"
          :src="img.src"
          alt=""
          loading="lazy"
          class="xv-cell-image"
          :style="img.style"
        >
      </div>
    </div>
    <div
      v-else
      class="xv-empty"
    >
      Файл не загружен
    </div>
  </div>
</template>

<script>
import { markRaw } from 'vue';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { imageAnchor, positionImages } from './xlsxImages';

function excelColor(argb) {
  return typeof argb === 'string' && /^(?:[a-f0-9]{2})?[a-f0-9]{6}$/i.test(argb)
    ? '#' + argb.slice(-6) : '';
}

const DEFAULT_COL_WIDTH = 64;
const DEFAULT_ROW_HEIGHT = 20;
const COL_WIDTH_FACTOR = 7.5;
const ROW_HEIGHT_FACTOR = 1.33;
const ROW_NUM_COL_WIDTH = 46;
const MAX_ROWS = 10000;
const MAX_COLUMNS = 256;
const MAX_DISPLAY_CELLS = 16000;
const MAX_BYTES = 16 * 1024 * 1024;
const TOO_LARGE = 'Книга слишком сложная для просмотра. Предел листа — 10 000 строк и 256 столбцов. Сократите объём данных или число объединений.';
const BAD_FILE = 'Не удалось прочитать файл. Проверьте формат XLSX.';

// Ограничиваем распаковку до передачи ExcelJS, который строит в памяти всю
// книгу и разворачивает каждое объединение, даже на невидимых листах.
async function preparePreview(buffer) {
  if (buffer.byteLength > MAX_BYTES) throw new RangeError();
  const zip = await JSZip.loadAsync(buffer);
  const files = Object.values(zip.files).filter(file => !file.dir);
  if (files.length > 512) throw new RangeError();
  let remaining = 2 * MAX_BYTES;
  let cells = 0;
  let merged = 0;
  for (const file of files) {
    const isSheet = /^xl\/worksheets\/[^/]+\.xml$/i.test(file.name);
    const chunks = [];
    await new Promise((resolve, reject) => {
      const stream = file.internalStream('uint8array');
      stream.on('data', chunk => {
        remaining -= chunk.length;
        if (remaining < 0) {
          stream.pause();
          reject(new RangeError());
          return;
        }
        if (isSheet) chunks.push(chunk);
      });
      stream.on('end', resolve).on('error', reject).resume();
    });
    if (!isSheet) continue;
    const decoder = new TextDecoder();
    const xml = chunks.map(chunk => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
    // Не строим ещё одно дерево всего листа. Число заполненных ячеек
    // ограничено отдельно от размеров разреженной сетки.
    cells += xml.match(/<c[\s/>]/g)?.length || 0;
    if (cells > 150000) throw new RangeError();
    for (const match of xml.matchAll(/<(?:row|c)\s[^>]*?\br\s*=\s*["']([A-Za-z]*)(\d+)["']/g)) {
      if (Number(match[2]) > MAX_ROWS) throw new RangeError();
      if (match[1] && !(parseRef(match[1] + match[2])?.col <= MAX_COLUMNS)) throw new RangeError();
    }
    for (const match of xml.matchAll(/<mergeCell\s[^>]*?\bref\s*=\s*["']([^"']+)["']/g)) {
      const [tl, br] = match[1].split(':').map(parseRef);
      if (!tl || !br || br.row < tl.row || br.col < tl.col) throw new Error();
      merged += (br.row - tl.row + 1) * (br.col - tl.col + 1);
      if (merged > 100000 || br.row > MAX_ROWS || br.col > MAX_COLUMNS) throw new RangeError();
    }
  }

  // ExcelJS различает префиксы одного пространства имён в свойствах книги.
  // Для отрисовки они не нужны. Учитываем их в лимитах выше, а из копии для
  // просмотра исключаем. Исходный буфер с меткой импорта остаётся у редактора.
  const properties = zip.file(/^\/?docProps\/core\.xml$/);
  if (!properties.length) return buffer;
  for (const file of properties) zip.remove(file.name);
  return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

function parseRef(ref) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/i.exec(ref);
  if (!match) return null;
  let col = 0;
  for (const ch of match[1].toUpperCase()) col = col * 26 + ch.charCodeAt(0) - 64;
  return { col, row: Number(match[2]) };
}

function rowAt(offsets, position) {
  let lo = 0;
  let hi = offsets.length - 1;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (offsets[mid + 1] <= position) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export default {
  name: 'XlsxViewer',
  props: {
    highlight: { type: Object, default: null },
    readOnly: Boolean,
    firstSheetOnly: Boolean,
    fileBuffer: { type: ArrayBuffer, default: null },
    mappings: { type: Array, default: () => [] },
    selectedCell: { type: String, default: '' },
    cellColors: { type: Map, default: () => new Map() },
    // Разделитель совмещённых полей: подсказка показывает, как склеится ячейка.
    concatSeparator: { type: String, default: ', ' },
  },
  emits: ['cell-click', 'cell-hover', 'ready', 'failed'],
  data() {
    return {
      sheets: [],
      placedImages: [],
      activeSheet: 0,
      loading: false,
      requestId: 0,
      scrollTop: 0,
      viewportHeight: 640,
      error: '',
    };
  },
  computed: {
    currentSheet() {
      return this.sheets[this.activeSheet] || { cols: [], rows: [], colWidths: [], tableWidth: 0 };
    },
    rowWindow() {
      const sheet = this.currentSheet;
      const { offsets, rowCount, virtual } = sheet;
      if (!rowCount) return { before: 0, after: 0, rows: [] };
      let first = virtual ? rowAt(offsets, Math.max(0, this.scrollTop - 140)) : 0;
      let last = virtual ? rowAt(offsets, this.scrollTop + this.viewportHeight + 140) : rowCount - 1;
      last = Math.min(rowCount - 1, last);
      first = sheet.groupStart[Math.min(first, rowCount - 1)];
      last = sheet.groupEnd[last] ?? last;
      const rows = [];
      for (let index = first; index <= last; index++) {
        rows.push(this.renderRow(sheet, index + 1));
      }
      return { rows, before: offsets[first], after: offsets[rowCount] - offsets[last + 1] };
    },
    // Ячейка -> подписи ВСЕХ привязанных к ней полей в том порядке, в котором бланк
    // их склеит. Раньше в Map лежала одна подпись, и у совмещённой ячейки было видно
    // только последнее поле - сколько их и в каком порядке, из превью не читалось.
    mappedCells() {
      const map = new Map();
      for (const m of this.mappings) {
        if (!m.cell_ref) continue;
        const ref = m.cell_ref.toUpperCase();
        const label = m.fieldLabel || m.field_path || '';
        if (!map.has(ref)) map.set(ref, []);
        map.get(ref).push(label);
      }
      return map;
    },
  },
  watch: {
    rowWindow: {
      flush: 'post',
      handler() { this.layoutImages(); },
    },
    firstSheetOnly(value) {
      if (value && this.activeSheet) this.switchSheet(0);
    },
    fileBuffer: {
      immediate: true,
      handler(buf) {
        this.parseWorkbook(buf);
      },
    },
  },
  beforeUnmount() {
    this.requestId++;
    this.observer?.disconnect();
  },
  methods: {
    // Тултип ячейки: адрес, а у совмещённой - сколько полей и как они склеятся.
    // Переиспользуем существующий тултип, свой пузырёк на бейдже обрезала бы ячейка.
    cellTooltip(ref) {
      const labels = this.mappedCells.get(ref) || [];
      if (labels.length < 2) return ref;
      return `${ref}: полей ${labels.length}, склеятся так - ${labels.join(this.concatSeparator)}`;
    },
    async parseWorkbook(buffer) {
      const request = ++this.requestId;
      this.observer?.disconnect();
      this.loading = !!buffer;
      this.error = '';
      this.sheets = [];
      this.placedImages = [];
      this.activeSheet = 0;
      this.scrollTop = 0;
      if (!buffer) return;
      try {
        const preview = await preparePreview(buffer);
        if (request !== this.requestId) return;
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(preview);
        if (request !== this.requestId) return;
        if (!workbook.worksheets.length) throw new Error();
        this.sheets = workbook.worksheets.map(ws => markRaw(this.parseSheet(ws, workbook)));
        this.loading = false;
        await this.$nextTick();
        if (request !== this.requestId) return;
        this.observeViewport();
        await this.$nextTick();
        if (request === this.requestId) this.$emit('ready');
      } catch (e) {
        if (request !== this.requestId) return;
        this.loading = false;
        this.error = e instanceof RangeError ? TOO_LARGE : BAD_FILE;
        this.sheets = [];
        this.$emit('failed', this.error);
      }
    },
    observeViewport() {
      this.observer?.disconnect();
      const el = this.$refs.viewport;
      if (!el) return;
      this.updateWindow();
      if (typeof ResizeObserver !== 'undefined') {
        this.observer = new ResizeObserver(() => {
          this.updateWindow();
          this.$nextTick(this.layoutImages);
        });
        this.observer.observe(el);
        if (this.currentSheet.imageMap?.size && this.$refs.table) this.observer.observe(this.$refs.table);
      }
    },
    layoutImages() {
      const sheet = this.currentSheet;
      this.placedImages = this.$refs.table && sheet.imageMap?.size
        ? positionImages(this.$refs.table, sheet, this.rowWindow) : [];
    },
    updateWindow() {
      const el = this.$refs.viewport;
      if (!el || !this.currentSheet.virtual) return;
      this.viewportHeight = el.clientHeight || 640;
      this.scrollTop = el.scrollTop;
    },
    switchSheet(index) {
      if (this.firstSheetOnly && index !== 0) return;
      this.activeSheet = index;
      this.scrollTop = 0;
      this.$nextTick(this.observeViewport);
    },
    async scrollToCell(ref) {
      const sheet = this.currentSheet;
      const pos = parseRef(ref);
      const el = this.$refs.viewport;
      if (!el || typeof ref !== 'string' || !pos || pos.row > sheet.rowCount || pos.col > sheet.cols.length) return false;
      const target = sheet.merges.get(ref.toUpperCase())?.master || ref.toUpperCase();
      if (sheet.virtual) {
        const { row } = parseRef(target);
        el.scrollTop = Math.max(0, sheet.offsets[row - 1] - this.viewportHeight / 2);
        this.updateWindow();
        await this.$nextTick();
      }
      const cell = el.querySelector(`[data-cell-ref="${target}"]`);
      cell?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
      return !!cell;
    },
    parseSheet(ws, workbook) {
      let colCount = ws.columnCount || 0;
      let rowCount = ws.rowCount || 0;
      if (colCount > MAX_COLUMNS || rowCount > MAX_ROWS) throw new RangeError();
      const merges = this.parseMerges(ws);
      const imageMap = this.parseImages(ws, workbook);
      // Рисунок может выходить за последнюю непустую ячейку листа.
      for (const { tl, br } of imageMap.values()) {
        colCount = Math.max(colCount, tl.col + 1, br ? br.col + 1 : 0);
        rowCount = Math.max(rowCount, tl.row + 1, br ? br.row + 1 : 0);
      }
      const cols = [];
      const colWidths = [];
      for (let c = 1; c <= colCount; c++) {
        const letter = this.colLetter(c);
        cols.push(letter);
        const col = ws.getColumn(c);
        const width = col.width ? Math.round(col.width * COL_WIDTH_FACTOR) : DEFAULT_COL_WIDTH;
        colWidths.push({ letter, width });
      }
      const tableWidth = ROW_NUM_COL_WIDTH + colWidths.reduce((sum, cw) => sum + cw.width, 0);
      const virtual = rowCount * colCount > MAX_DISPLAY_CELLS || rowCount > 500;
      const offsets = [0];
      // Границы окна не должны разрезать вертикальное объединение, в том
      // числе цепочку пересекающихся по высоте объединений в разных столбцах.
      const ends = [];
      for (const [ref, merge] of merges) {
        if (merge.rowspan <= 1) continue;
        const start = parseRef(ref).row - 1;
        ends[start] = Math.max(ends[start] || 0, start + merge.rowspan - 1);
      }
      const groupStart = [];
      const groupEnd = [];
      for (let i = 0; i < rowCount;) {
        const start = i;
        let end = start;
        while (i <= end) {
          end = Math.max(end, ends[i] || 0);
          const height = ws.findRow(i + 1)?.height;
          const px = height ? Math.round(height * ROW_HEIGHT_FACTOR) : DEFAULT_ROW_HEIGHT;
          offsets.push(offsets[i] + (virtual ? Math.max(24, px) : px));
          i++;
        }
        if ((i - start) * colCount > MAX_DISPLAY_CELLS) throw new RangeError();
        for (let n = start; n <= end; n++) {
          groupStart[n] = start;
          groupEnd[n] = end;
        }
      }
      return { ws, name: ws.name, cols, rowCount, colWidths, tableWidth, virtual,
        offsets, groupStart, groupEnd, merges, imageMap };
    },
    renderRow(sheet, num) {
      const row = sheet.ws.findRow(num);
      const cells = [];
      for (let col = 1; col <= sheet.cols.length; col++) {
        const ref = sheet.cols[col - 1] + num;
        const merge = sheet.merges.get(ref);
        if (merge?.hidden) continue;
        // getCell создаёт пустую ячейку в книге. При прокрутке разреженной
        // таблицы это постепенно заполнило бы все 2,56 млн позиций.
        const cell = row?.findCell(col);
        cells.push({
          ref,
          value: cell?.value,
          display: cell ? this.formatCellValue(cell) : '',
          style: cell ? this.extractStyle(cell, merge) : {},
          colspan: merge?.colspan,
          rowspan: merge?.rowspan,
        });
      }
      return { num, cells, height: sheet.offsets[num] - sheet.offsets[num - 1] };
    },
    parseMerges(ws) {
      const map = new Map();
      for (const mergeRange of ws.model.merges || []) {
        const parts = mergeRange.split(':');
        if (parts.length !== 2) continue;
        const tl = parseRef(parts[0]);
        const br = parseRef(parts[1]);
        if (!tl || !br) continue;

        const colspan = br.col - tl.col + 1;
        const rowspan = br.row - tl.row + 1;

        const tlRef = parts[0].toUpperCase();
        map.set(tlRef, { colspan, rowspan, hidden: false });

        for (let r = tl.row; r <= br.row; r++) {
          for (let c = tl.col; c <= br.col; c++) {
            const ref = this.colLetter(c) + r;
            if (ref !== tlRef) {
              map.set(ref, { hidden: true, master: tlRef });
            }
          }
        }
      }
      return map;
    },
    parseImages(ws, workbook) {
      const map = new Map();
      const images = ws.getImages?.() || [];
      if (images.length > 64) throw new RangeError();
      const sources = new Map();
      for (const img of images) {
        const tl = imageAnchor(img.range?.tl, MAX_COLUMNS, MAX_ROWS);
        const br = imageAnchor(img.range?.br, MAX_COLUMNS, MAX_ROWS);
        if (!tl || (img.range.br && !br)) continue;
        const media = workbook.getImage(img.imageId);
        if (!media?.buffer) continue;
        if (media.buffer.byteLength > 4 * 1024 * 1024) throw new RangeError();
        const bytes = new Uint8Array(media.buffer);
        // Только встроенные растровые изображения. Не используем имена,
        // расширения, ссылки и произвольный MIME из книги.
        const png = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v);
        const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
        if (!png && !jpeg) continue;
        if (!sources.has(img.imageId)) {
          const mime = png ? 'image/png' : 'image/jpeg';
          sources.set(img.imageId, `data:${mime};base64,${this.bufferToBase64(bytes)}`);
        }
        map.set(map.size, { src: sources.get(img.imageId), tl, br, ext: img.range.ext });
      }
      return map;
    },
    bufferToBase64(buffer) {
      const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      return btoa(binary);
    },
    colLetter(num) {
      let s = '';
      while (num > 0) {
        num--;
        s = String.fromCharCode(65 + (num % 26)) + s;
        num = Math.floor(num / 26);
      }
      return s;
    },
    formatCellValue(cell) {
      if (cell.value === null || cell.value === undefined) return '';
      if (typeof cell.value === 'object') {
        if (cell.value.richText) {
          return cell.value.richText.map(r => r.text).join('');
        }
        if (cell.value instanceof Date) return cell.value.toLocaleDateString('ru-RU', { timeZone: 'UTC' });
        if (cell.value.text) return String(cell.value.text);
        if (cell.value.result !== undefined) return String(cell.value.result);
        return '';
      }
      return String(cell.value);
    },
    extractStyle(cell, mergeInfo) {
      const style = {};

      if (cell.font) {
        if (cell.font.bold) style.fontWeight = 'bold';
        if (cell.font.italic) style.fontStyle = 'italic';
        if (cell.font.underline) style.textDecoration = 'underline';
        if (Number.isFinite(cell.font.size)) style.fontSize = Math.min(100, cell.font.size) + 'px';
        if (cell.font.name && /^[\p{L}\p{N} _.-]+$/u.test(cell.font.name)) style.fontFamily = cell.font.name + ', sans-serif';
        if (cell.font.color && cell.font.color.argb) {
          style.color = excelColor(cell.font.color.argb);
        }
      }

      if (cell.fill && cell.fill.fgColor && cell.fill.fgColor.argb) {
        const hex = excelColor(cell.fill.fgColor.argb);
        if (hex.toLowerCase() !== '#000000') style.backgroundColor = hex;
      }

      if (cell.alignment) {
        if (cell.alignment.horizontal) {
          const hmap = { centerContinuous: 'center', distributed: 'justify', fill: 'left' };
          const align = hmap[cell.alignment.horizontal] || cell.alignment.horizontal;
          if (['left', 'center', 'right', 'justify'].includes(align)) style.textAlign = align;
        }
        if (cell.alignment.vertical) {
          const vmap = { top: 'top', middle: 'middle', bottom: 'bottom' };
          style.verticalAlign = vmap[cell.alignment.vertical] || 'middle';
        }
        if (cell.alignment.wrapText) {
          style.whiteSpace = 'pre-wrap';
          style.wordBreak = 'break-word';
        }
      }

      if (cell.border) {
        const toBorder = (b) => {
          if (!b || !b.style) return '';
          const styleMap = {
            thin: '1px solid',
            medium: '2px solid',
            thick: '3px solid',
            dotted: '1px dotted',
            dashed: '1px dashed',
            double: '3px double',
            hair: '1px solid',
          };
          const bStyle = styleMap[b.style] || '1px solid';
          let color = '#000';
          if (b.color && b.color.argb) {
            color = excelColor(b.color.argb) || '#000';
          }
          return `${bStyle} ${color}`;
        };
        if (cell.border.top) style.borderTop = toBorder(cell.border.top);
        if (cell.border.bottom) style.borderBottom = toBorder(cell.border.bottom);
        if (cell.border.left) style.borderLeft = toBorder(cell.border.left);
        if (cell.border.right) style.borderRight = toBorder(cell.border.right);
      }

      if (mergeInfo && !mergeInfo.hidden && (mergeInfo.colspan > 1 || mergeInfo.rowspan > 1)) {
        style.overflow = 'visible';
      }

      return style;
    },
    cellStyle(cell) {
      const base = { ...cell.style };
      const color = this.cellColors.get(cell.ref);
      if (color) {
        base.outline = `2px solid ${color}`;
        base.outlineOffset = '-2px';
      }
      return base;
    },
    onCellClick(cell) {
      if (this.readOnly || cell.hidden) return;
      this.$emit('cell-click', cell.ref);
    },
  },
};
</script>

<style scoped>
.xlsx-viewer {
  border: 1px solid var(--color-border);
  border-radius: 8px;
  overflow: hidden;
  background: var(--surface);
  min-height: 200px;
  display: flex;
  flex-direction: column;
}

.xlsx-viewer.loading {
  opacity: 0.7;
}

.xv-loading,
.xv-error,
.xv-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  color: var(--text-muted);
  font-size: 13px;
}

.xv-error {
  color: var(--danger-text);
}

.xv-content {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.xv-tabs {
  display: flex;
  gap: 2px;
  padding: 4px 8px 0;
  background: var(--surface-2);
  border-bottom: 1px solid var(--color-border);
}

.xv-tab {
  padding: 4px 12px;
  border: 1px solid var(--color-border);
  border-bottom: none;
  border-radius: 4px 4px 0 0;
  background: var(--surface);
  font-size: 12px;
  cursor: pointer;
}

.xv-tab.active {
  background: var(--color-primary);
  color: var(--accent-contrast);
  border-color: var(--accent);
}

.xv-table-wrap {
  position: relative;
  overflow: auto;
  flex: 1;
  /* Бумага под ячейками: без своей заливки островок не виден - ячейки
     прозрачны, и сквозь них смотрел бы тёмный фон вьюера. */
  background: var(--surface);
}

.xv-notice,
.xv-tabs {
  flex-shrink: 0;
  overflow-x: auto;
}

.xv-col-num {
  width: 46px;
}

.xv-table {
  border-collapse: collapse;
}

.xv-table th,
.xv-table td {
  border: 1px solid var(--border);
  padding: 2px 4px;
}

.xv-corner {
  width: 46px;
  min-width: 46px;
  background: var(--border);
}

.xv-col-header {
  background: var(--border);
  text-align: center;
  font-weight: 600;
  font-size: 10px;
  color: var(--text-muted);
  position: sticky;
  top: 0;
  z-index: 2;
}

.xv-row-header {
  background: var(--border);
  text-align: center;
  font-weight: 600;
  font-size: 10px;
  color: var(--text-muted);
  position: sticky;
  left: 0;
  z-index: 1;
  width: 46px;
  min-width: 46px;
}

.xv-cell {
  cursor: pointer;
  position: relative;
  transition: background-color 0.1s;
}

.xv-cell::after {
  content: attr(data-tooltip);
  position: absolute;
  bottom: calc(100% + 4px);
  left: 50%;
  transform: translateX(-50%) scale(0.9);
  background: var(--hint-bg);
  color: var(--hint-text);
  padding: 3px 7px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  pointer-events: none;
  opacity: 0;
  z-index: 20;
  transition: opacity 0.15s ease, transform 0.15s ease;
  transition-delay: 0s;
}

.xv-cell:hover::after {
  opacity: 1;
  transform: translateX(-50%) scale(1);
  transition-delay: 0.5s;
}

.xlsx-viewer:not(.xv-read-only) .xv-cell:hover {
  background-color: var(--accent-tint) !important;
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.xv-read-only .xv-cell {
  cursor: default;
}

.xv-notice {
  padding: 6px 10px;
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.xv-highlight .xv-row-header {
  background: var(--color-primary);
  color: var(--accent-contrast);
}

.xv-highlight .xv-cell {
  box-shadow: inset 0 0 0 100vmax var(--accent-tint);
}

.xv-virtual {
  max-height: min(72vh, 960px);
  overflow-anchor: none;
}

.xv-table .xv-spacer td {
  border: none;
  padding: 0;
}

.xv-cell.selected {
  background-color: var(--accent-tint) !important;
  outline: 2px solid var(--color-primary);
  outline-offset: -2px;
}

.xv-cell.mapped {
  background-color: var(--success-bg) !important;
}

.xv-cell.mapped:hover {
  background-color: var(--success-bg) !important;
}

.xv-cell-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
}

.xv-cell-image {
  position: absolute;
  max-width: none;
  pointer-events: none;
  user-select: none;
}

.xv-mapped-badge {
  position: absolute;
  top: 0;
  right: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 1px;
  background: var(--color-primary);
  color: var(--accent-contrast);
  font-size: 8px;
  padding: 1px 3px;
  border-radius: 0 0 0 4px;
  max-width: 60px;
  overflow: hidden;
  white-space: nowrap;
}

.xv-mapped-part {
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* Номер = порядок склейки в ячейке: первым в бланк пойдёт поле с единицей. */
.xv-mapped-order {
  display: inline-block;
  min-width: 8px;
  margin-right: 2px;
  padding: 0 1px;
  border-radius: 2px;
  background: var(--accent-contrast);
  color: var(--color-primary);
  font-weight: 700;
  text-align: center;
}

</style>
