import { getPDConsentCollection } from '@/api/pdConsent';
import { formatLogin } from '@/utils/formatName';
import { useDeletionsStore } from '@/stores/deletions';
import { buildSearchVariants, matchesSearch } from '@/utils/searchVariants';

export default {
  data() {
    return {
      // Сводка сбора согласий: грузится вместе с разделом и после каждого действия,
      // которое меняет состав согласившихся (подъём редакции).
      pdcCollection: null,
      pdcCollectionLoading: false,
      pdcExporting: false,
      // Поиск и фильтр по списку не подтвердивших. Сам список приходит урезанным
      // (первые PendingListLimit), поэтому при первом же запросе догружаем полный:
      // искать по видимой полусотне значит врать администратору «никого не нашлось».
      pdcPendingQuery: '',
      pdcPendingOrg: null,
      pdcPendingFull: null,
      pdcPendingFullLoading: false,
    };
  },
  computed: {
    pdcCollectionRatio() {
      const c = this.pdcCollection;
      if (!c || !c.total) return 1;
      return Math.min(1, Math.max(0, c.accepted / c.total));
    },

    pdcCollectionPercent() {
      return Math.round(this.pdcCollectionRatio * 100);
    },

    /** Список, по которому идут поиск и фильтр: полный, если он уже догружен. */
    pdcPendingSource() {
      return this.pdcPendingFull || this.pdcCollection?.pending_users || [];
    },

    pdcPendingOrgOptions() {
      const names = new Set();
      for (const person of this.pdcPendingSource) {
        if (person.organization) names.add(person.organization);
      }
      return [{ id: null, name: 'Все организации' }]
        .concat([...names].sort((a, b) => a.localeCompare(b, 'ru')).map((name) => ({ id: name, name })));
    },

    pdcPendingRows() {
      const variants = buildSearchVariants(this.pdcPendingQuery);
      return this.pdcPendingSource.filter((person) => {
        if (this.pdcPendingOrg && person.organization !== this.pdcPendingOrg) return false;
        if (!this.pdcPendingQuery.trim()) return true;
        return matchesSearch(
          `${person.full_name || ''} ${person.username || ''} ${person.organization || ''}`,
          variants,
        );
      });
    },

    /**
     * Список на руках целиком. Пока это не так, поиск отвечает только за
     * показанную часть, и молчать об этом нельзя: «никого не нашлось» тогда
     * означает «не нашлось среди показанных», а выглядит как факт.
     */
    pdcPendingComplete() {
      if (!this.pdcCollection) return true;
      return !this.pdcCollection.truncated || Boolean(this.pdcPendingFull);
    },

    /** Поиск или фильтр сузили список - об этом стоит сказать числом. */
    pdcPendingFiltered() {
      return this.pdcPendingRows.length !== this.pdcPendingSource.length;
    },
  },
  watch: {
    // Догрузка полного списка могла не удаться. Следующая же попытка поиска -
    // самый естественный момент попробовать снова: именно она от полноты зависит.
    pdcPendingQuery() {
      if (!this.pdcPendingComplete) this.loadPdcPendingFull();
    },
    pdcPendingOrg() {
      if (!this.pdcPendingComplete) this.loadPdcPendingFull();
    },
  },
  methods: {
    async fetchPdcCollection() {
      this.pdcCollectionLoading = true;
      try {
        this.pdcCollection = await getPDConsentCollection();
        this.pdcPendingFull = null;
        if (this.pdcCollection?.truncated) this.loadPdcPendingFull();
      } catch (error) {
        console.error('Не удалось загрузить сводку по сбору согласий:', error);
        this.pdcCollection = null;
      } finally {
        this.pdcCollectionLoading = false;
      }
    },

    /**
     * Догружает полный список не подтвердивших. Нужен поиску и фильтру: искать по
     * показанной части значит отвечать «никого не нашлось» про человека, который в
     * списке есть. Грузим один раз на обновление сводки.
     */
    async loadPdcPendingFull() {
      if (this.pdcPendingFullLoading || this.pdcPendingFull) return;
      this.pdcPendingFullLoading = true;
      try {
        const full = await getPDConsentCollection({ full: true });
        this.pdcPendingFull = full?.pending_users || null;
      } catch (error) {
        // Молчать нельзя: подпись под таблицей скажет, что список неполный, а
        // следующая попытка поиска попробует догрузить его снова.
        console.error('Не удалось загрузить полный список не подтвердивших:', error);
      } finally {
        this.pdcPendingFullLoading = false;
      }
    },

    /** Логин с собачкой; прочерк, когда логина нет. */
    loginLabel(username) {
      return formatLogin(username) || '-';
    },

    async exportPdcPending() {
      if (!this.pdcCollection?.pending_users?.length) return;
      this.pdcExporting = true;
      try {
        // В файл идут ВСЕ, а не показанная часть: урезанная выгрузка тихо теряет людей.
        // Полный список обычно уже на руках - его тянет таблица ради поиска.
        // Идём на сервер только если догрузка не удалась.
        let rows = this.pdcPendingFull || this.pdcCollection.pending_users || [];
        if (this.pdcCollection.truncated && !this.pdcPendingFull) {
          const full = await getPDConsentCollection({ full: true });
          rows = full.pending_users || [];
        }
        const ExcelJS = (await import('exceljs')).default;
        const workbook = new ExcelJS.Workbook();
        const sheet = workbook.addWorksheet('Не подтвердили');

        const headerRow = sheet.addRow(['ФИО', 'Логин', 'Организация']);
        headerRow.height = 25;
        headerRow.eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F5BDF' } };
          cell.font = { name: 'Verdana', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
        });
        rows.forEach((person) => {
          sheet.addRow([person.full_name, person.username, person.organization]);
        });
        sheet.columns.forEach((column) => { column.width = 32; });

        const buffer = await workbook.xlsx.writeBuffer();
        const blob = new Blob([buffer], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        const url = window.URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `Не подтвердили согласие_Редакция № ${this.pdcCollection.version}.xlsx`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.URL.revokeObjectURL(url);
      } catch (error) {
        useDeletionsStore().notify({
          prefix: error?.message || 'Не удалось выгрузить список',
          type: 'error',
        });
      } finally {
        this.pdcExporting = false;
      }
    },
  },
};
