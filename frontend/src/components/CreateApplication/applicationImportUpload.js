import { uploadImportList } from '@/api/blankImport'
import { useDeletionsStore } from '@/stores/deletions'

// Одна загрузка принадлежит одному открытию панели. Даже при возврате к тому же
// вложению прежний ответ не должен заменять новую сводку или снимать её занятость.
export default {
  data() {
    return { importUploadSeq: 0, importUploading: false, importResult: null }
  },
  methods: {
    // При объединении дубля предварительные строки нужны для восстановления
    // сводки. Здесь закрываем только панель, без очистки данных вложения.
    resetImportPanel() {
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
