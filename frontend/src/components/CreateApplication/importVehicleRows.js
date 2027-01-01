import { isByFactVehicle } from '@/utils/byFactVehicle';

export default {
  props: {
    byFactTaken: Boolean,
    byFactChoice: { type: Number, default: null },
  },
  computed: {
    byFactRows() {
      return this.isPeople ? [] : this.acceptedRows.filter(row => isByFactVehicle(row.vehicle));
    },
    regularVehicles() {
      return this.acceptedRows.filter(row => !isByFactVehicle(row.vehicle))
        .map(row => this.buildVehicleFromRow(row, false));
    },
    showByFactChoice() {
      return this.byFactRows.length > 1 || (this.byFactRows.length === 1 &&
        (this.byFactTaken || !this.byFactChoice));
    },
  },
  methods: {
    factLimitReached(row) {
      return !this.isPeople && row.fields.isByFact && (this.byFactTaken || this.byFactChoice > 0);
    },
    chooseByFact(rowNumber) {
      if (this.byFactTaken) return;
      const row = this.byFactRows.find(r => r.row_number === rowNumber);
      if (!row && rowNumber !== 0) return;
      this.$emit('choose-by-fact', { rowNumber, vehicle: row ? this.buildVehicleFromRow(row, false) : null });
    },
    buildVehicleFromRow(row, isFixed) {
      const veh = row.original ? row.original.vehicle : row.vehicle;
      // Собранный номер строки правки - части ячеек через пробел, тот же вид, что
      // отдаёт VehicleForm (numberParts.join(' ')) - см. rowPlateValue.
      const fields = isFixed
        ? { plateNumber: this.rowPlateValue(row), mark: row.fields.mark, formatId: row.fields.formatId }
        : { plateNumber: veh.car_number, mark: veh.car_brand, formatId: null };
      const mark = (fields.mark || '').trim() || null;
      return {
        plateNumber: (fields.plateNumber || '').trim(),
        mark,
        markId: null,
        markName: mark,
        unloadingPlace: this.formatSelectedNames(this.selectedUnloadPlaces, this.unloadPlacesOptions),
        unloadPlaces: [...this.selectedUnloadPlaces],
        passage_tables: [...this.selectedPassageTables],
        // Формат, выбранный в карточке ошибки, уезжает вместе со строкой в то же поле,
        // которым пользуется VehicleForm при ручном добавлении/правке (см.
        // applyEditedVehicleNumber) - второго поля под это заводить не нужно. У строки
        // "по факту" формата может не быть - там номер и не разбирается.
        formatId: fields.formatId || null,
        isExisting: false,
      };
    },
  },
};
