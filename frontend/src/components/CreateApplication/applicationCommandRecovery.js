import { recoverApplicationCommand } from '@/services/applicationCommand'

import { useDeletionsStore } from '@/stores/deletions'
export default {
  methods: {
    async recoverSubmittedCommand(options) {
      const result = await recoverApplicationCommand('application.submit', options);
      if (this.formClosed) return true;
      if (!result) return false;
      this.handleSubmissionResult(result);
      return true;
    },
    // До получения ответа запоминаем только факт правки. Копии полей не нужны.
    trackSubmittedForm() {
      this._stopSubmissionWatch?.();
      this._stopSubmissionWatch = this.$watch(
        () => [this.applicationHeader, this.message, this.readers, this.applicationFileIds,
          this.pendingFileCount, this.attachments, this.vehiclesByAttachment,
          this.employeesByAttachment, this.itemsByAttachment, this.attachmentDatesByAttachment,
          this.applicationUnloadPlaces, this.customFieldsByAttachment],
        () => this.stopSubmissionWatch(),
        { deep: true, flush: 'sync' },
      );
    },
    stopSubmissionWatch() {
      this._stopSubmissionWatch?.();
      this._stopSubmissionWatch = null;
    },
    handleSubmissionResult(result) {
      // После перезагрузки или новых правок старый ответ не должен стереть новую форму.
      if (this.hasUnsavedApplication && !this._stopSubmissionWatch) {
        useDeletionsStore().notify({
          bold: 'Предыдущая заявка №' + result.application_number + ' отправлена.',
          suffix: ' Текущие изменения остались в форме.', type: 'success',
        });
        return;
      }
      this.stopSubmissionWatch();
      this.acceptSubmittedApplication(result);
    },
    acceptSubmittedApplication(result) {
      // Файлы уже привязаны к заявке - список в форме больше не нужен.
      this.applicationFileIds = [];
      this.$refs.filesUpload?.reset();
      this.createdApplicationNumber = result.application_number;
      this.createdAttachmentsData = this.attachments.map(att => {
        const dateData = this.attachmentDatesByAttachment[this.attachmentKey(att)] || this.getDefaultDateData();
        let period = '';
        let time = '';

        if (dateData.isOneDay) {
          period = dateData.singleDate || '';
        } else if (dateData.startDate || dateData.endDate) {
          period = `${dateData.startDate || ''} - ${dateData.endDate || ''}`.trim();
        }

        if (dateData.startTime && dateData.endTime) {
          time = `${dateData.startTime} - ${dateData.endTime}`;
        }

        return {
          display_name: att.display_name || att.name,
          period,
          time
        };
      });
      this.showSuccessModal = true;
    },
  },
}
