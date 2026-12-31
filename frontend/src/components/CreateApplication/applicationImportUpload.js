import { uploadImportList } from '@/api/blankImport'
import { useDeletionsStore } from '@/stores/deletions'

// Ручной ввод остаётся в своём компоненте. Запоминаем только то, нужно ли
// оставить его на время разбора. Настройки следующей строки не мешают подаче.
function manualEntry(refs) {
  const person = refs.employeeForm
  const car = refs.vehicleForm
  if (person?.editingEmployee || car?.editingVehicle || car?.vehicleEditPending) return 'edit'
  if (person && (person.lastName || person.firstName || person.middleName || person.position ||
      person.passportSeriesNumber || person.patentNumber || person.selectedPermission || person.pdConsent ||
      person.documentAtPost || person.pendingDocumentAtPost || person.selectedExistingEmployees?.length)) return 'new'
  if (car && (car.numberParts?.some(Boolean) || car.selectedMark || car.isNumberByFact ||
      car.isMarkByFact || car.selectedExistingCars?.length)) return 'new'
  if (person?.selectedCitizenship || person?.pendingCitizenshipId || person?.permissionQuery ||
      person?.selectedPassageTables?.length || car?.selectedFormat || car?.markSearch ||
      car?.selectedPassageTables?.length) return 'selection'
  return null
}

// Одна загрузка принадлежит одному открытию панели. Даже при возврате к тому же
// вложению прежний ответ не должен заменять новую сводку или снимать её занятость.
export default {
  data() {
    return {
      importUploadSeq: 0, importUploading: false, importResult: null,
      keepManualEntry: false, manualEntryOwner: null,
    }
  },
  computed: {
    manualEntryVisible() { return !this.importMode || this.importPausedForEdit },
  },
  watch: {
    selectedAttachment(next, previous) {
      if (this.manualEntryOwner == null || this.manualEntryOwner === this.attachmentKey(next)) return
      this.manualEntryOwner = null
      // Одинаковый тип и номер строки не означают, что это та же запись.
      // Скрытый редактор первого списка не должен стать редактором второго.
      if (previous?.attachment_type !== next?.attachment_type) return
      if (next?.attachment_type === 'people') this.employeeFormKey++
      if (next?.attachment_type === 'cars') this.vehicleFormKey++
    },
  },
  methods: {
    toggleImportMode() {
      if (this.pendingAttachmentKey != null) return
      if (this.importMode) return this.closeImportMode()
      const state = manualEntry(this.$refs)
      this.keepManualEntry = !!state
      this.manualEntryOwner = state && state !== 'selection' ? this.attachmentKey(this.selectedAttachment) : null
      this.importMode = true
    },
    // Список остаётся доступен, пока форма скрыта. Правка удалённой строки
    // не должна вернуться при закрытии панели или попасть в другую запись.
    cancelRemovedImportEdit() {
      if (!this.importMode) return
      const editor = this.$refs.employeeForm ?? this.$refs.vehicleForm
      const row = editor?.editingEmployee ?? editor?.editingVehicle
      if (!row) return
      const rows = editor.editingEmployee ? this.employees : this.vehicles
      if (!rows.some(item => item.id === row.id)) editor.cancelEdit()
    },
    // Не затираем начатую правку другой строкой и не отправляем её старую версию.
    // При возврате к форме разбор файла и предварительные строки остаются на месте.
    returnToManualEntry() {
      if (!this.importMode || !this.keepManualEntry) return false
      const state = manualEntry(this.$refs)
      if (state !== 'edit' && state !== 'new') return false
      this.importPausedForEdit = true
      this.scrollToEntityForm()
      useDeletionsStore().notify({
        bold: state === 'edit' ? 'Примените или отмените правку строки.' : 'Добавьте запись или очистите поля.',
        type: 'error',
      })
      return true
    },
    pauseImportForEdit(openEditor) {
      if (this.returnToManualEntry()) return
      if (this.manualEntryVisible) return openEditor()
      const attachment = this.selectedAttachment
      this.importPausedForEdit = true
      this.$nextTick(() => {
        if (this.importPausedForEdit && this.selectedAttachment === attachment) openEditor()
      })
    },
    resumeImportAfterEdit() {
      this.importPausedForEdit = false
    },
    // При объединении дубля предварительные строки нужны для восстановления
    // сводки. Здесь закрываем только панель, без очистки данных вложения.
    resetImportPanel() {
      this.keepManualEntry = false
      this.importMode = false
      this.importPausedForEdit = false
      this.resetImportResult()
    },
    resetImportResult() {
      this.importUploadSeq++
      this.importUploading = false
      this.importResult = null
    },
    async uploadImportFile(file) {
      const selected = this.selectedAttachment
      if (!selected || this.formClosed || this.importUploading || this.pendingAttachmentKey != null) return
      const seq = ++this.importUploadSeq
      const current = () => seq === this.importUploadSeq && !this.formClosed && this.selectedAttachment === selected
      this.importUploading = true
      try {
        const result = await uploadImportList(selected.template_id || selected.id, file)
        if (current()) this.importResult = result
      } catch (error) {
        if (current()) useDeletionsStore().notify({
          prefix: 'Не удалось загрузить список: ',
          bold: error.message || 'ошибка сервера',
          type: 'error',
        })
      } finally {
        if (seq === this.importUploadSeq) this.importUploading = false
      }
    },
  },
}
