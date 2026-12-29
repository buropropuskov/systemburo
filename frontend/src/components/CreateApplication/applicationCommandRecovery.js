import { recoverApplicationCommand, finishApplicationCommand } from '@/services/applicationCommand'
import { fetchApplicationFiles, fetchApplicationDraftFiles } from '@/api/applicationFiles'
import { useDeletionsStore } from '@/stores/deletions'
import { matchesSubmittedForm, submissionComposition } from './submittedForm'

const UNKNOWN = 'Прежняя отправка пока не подтверждена. Проверьте список заявок. Новая заявка не отправлена.';

export default {
  data: () => ({ checkingSubmission: false, awaitingSubmission: false, submissionChanges: null }),
  watch: {
    formClosed: {
      flush: 'sync',
      handler(closed) {
        if (closed) this.clearSubmission();
      },
    },
  },
  beforeUnmount() { this.clearSubmission(); },
  methods: {
    clearSubmission() {
      this._submitted = null;
      this.awaitingSubmission = false;
      this.submissionChanges = null;
    },
    async recoverSubmittedCommand(options) {
      if (this.formClosed || this.checkingSubmission || this.submissionChanges || this.showSuccessModal) return true;
      this.checkingSubmission = true;
      let key;
      try {
        const result = await recoverApplicationCommand('application.submit', options && {
          ...options, onChecked: checked => { key = checked; },
        });
        if (this.formClosed) return true;
        if (result) {
          this.handleSubmissionResult(result, key);
          return true;
        }
        if (!key && !this._submitted) {
          this.awaitingSubmission = false;
          return false;
        }
        // unknown не разрешает начать другую команду. Возможен лишь ручной повтор
        // без привязок к справочникам и загрузки, с проверкой ключа и хеша тела.
        this.awaitingSubmission = true;
        key ??= this._submitted?.key;
        if (!key || !this.canSubmit || this.pendingFileCount || this.deferBuffer?.files.length) throw new Error(UNKNOWN);
        if (this._submitted) {
          if (key !== this._submitted.key || !matchesSubmittedForm(this, this._submitted)) throw new Error(UNKNOWN);
        } else if (submissionComposition(this) == null) {
          throw new Error(UNKNOWN);
        }
        await this.sendCompleteApplication(key);
        return true;
      } catch (error) {
        if (!this.formClosed) {
          this.awaitingSubmission = true;
          useDeletionsStore().notify({ bold: error.message || UNKNOWN, type: 'error' });
        }
        return true;
      } finally {
        this.checkingSubmission = false;
      }
    },
    // Снимок живёт только в экземпляре открытой формы. Имена нужны для подписи,
    // сравниваем же исключительно ID, порядок и наличие локальных файлов.
    trackSubmittedForm(command, composition = submissionComposition(this), name = null, ids = this.applicationFileIds, requiredUsers) {
      this._submitted = {
        key: command?.key, composition, name, requiredUsers,
        ids: [...ids],
      };
    },
    finishSubmissionAttempt(command, status, documentRevisionChanged = false) {
      finishApplicationCommand(command, status, { documentRevisionChanged });
      if (this.formClosed || !command || this._submitted?.key !== command.key) return;
      if (documentRevisionChanged || (status >= 400 && status < 500 && status !== 409)) this.clearSubmission();
      else this.awaitingSubmission = true;
    },
    handleSubmissionResult(result, key) {
      if (this.formClosed || this.submissionChanges || this.showSuccessModal) return;
      const sent = this._submitted;
      if (sent && key && sent.key !== key) return;
      this.clearSubmission();
      if (sent ? matchesSubmittedForm(this, sent) : !this.hasUnsavedApplication) {
        this.acceptSubmittedApplication(result);
        return;
      }
      this.resetConfirmation();
      this.createdApplicationNumber = result.application_number;
      if (sent) {
        const attached = new Set(sent.ids);
        this.applicationFileIds = this.applicationFileIds.filter(id => !attached.has(id));
      }
      this.submissionChanges = {
        number: result.application_number, id: result.application_id, name: sent?.name,
        hadFiles: !!sent?.ids.length, unchecked: !sent && this.applicationFileIds.length > 0, checking: false,
      };
      if (this.submissionChanges.unchecked) this.checkSubmissionFiles();
    },
    // После восстановления без снимка отсутствие ID в одном списке ничего
    // не доказывает. Оставляем только явно найденные собственные черновики.
    async checkSubmissionFiles() {
      const current = this.submissionChanges;
      if (!current?.unchecked || current.checking || this.formClosed) return;
      current.checking = true;
      try {
        const attached = await fetchApplicationFiles(current.id);
        if (this.submissionChanges !== current || this.formClosed) return;
        const ids = new Set(attached.map(file => file.id));
        current.hadFiles = ids.size > 0;
        this.applicationFileIds = this.applicationFileIds.filter(id => !ids.has(id));
        const unresolved = new Set(this.applicationFileIds);
        for (let page = 1; unresolved.size; page++) {
          const { items, meta } = await fetchApplicationDraftFiles(page, 20);
          if (this.submissionChanges !== current || this.formClosed) return;
          for (const file of items) unresolved.delete(file.id);
          if (!items.length || !(page * 20 < meta?.total)) break;
        }
        if (unresolved.size) throw new Error();
        current.unchecked = false;
      } catch {
        if (this.submissionChanges === current && !this.formClosed) useDeletionsStore().notify({
          bold: 'Не удалось проверить файлы прежней заявки. Повторите проверку.', type: 'error',
        });
      } finally {
        current.checking = false;
      }
    },
    startNewApplication() {
      if (!this.submissionChanges || this.formClosed || this.isSubmitting) return;
      if (this.submissionChanges.unchecked) return this.checkSubmissionFiles();
      this.submissionChanges = null;
      this.createdApplicationNumber = '';
      this.resetConfirmation();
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
