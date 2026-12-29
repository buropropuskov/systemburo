import { createSupplement } from '@/api/applications';
import {
    prepareApplicationCommand, finishApplicationCommand, rememberApplicationCommandDraft,
    restoreApplicationCommandDraft, recoverApplicationCommand,
} from '@/services/applicationCommand';
import { useDeletionsStore } from '@/stores/deletions';
import { SUPPLEMENT_MERGED, SUPPLEMENT_PENDING } from '@/utils/supplementStatuses';

// Снимок нужен до первого await. Пока готовится ключ, окно уже можно закрыть и открыть снова.
function snapshot(form) {
    return {
        rowsByAttachment: JSON.parse(JSON.stringify(form.rowsByAttachment)),
        rowIdCounter: form.rowIdCounter,
        comment: form.comment,
        selectedAttachmentId: form.selectedAttachmentId,
    };
}

function changed(form, draft) {
    return form.comment !== draft.comment || JSON.stringify(form.rowsByAttachment) !== JSON.stringify(draft.rowsByAttachment);
}

// Пока шёл запрос, в новом окне могли уже подтвердить другую редакцию.
function handleRejectedRevision(form, rejected) {
    const current = form.consentGiven;
    const needsConfirmation = !current || (current.publication_id === rejected.publication_id
        && current.version === rejected.version && current.hash === rejected.hash);
    if (needsConfirmation) form.refreshConfirmation();
    useDeletionsStore().notify({
        bold: needsConfirmation
            ? 'Подтвердите актуальную редакцию документа'
            : 'Дополнение не отправлено. Проверьте данные и отправьте ещё раз.',
        type: 'error',
    });
}

// В повторно открытом окне могли изменить одну из строк или добавить новую.
// Убираем только то, что в точности совпало с принятой частью этого же черновика.
function removeSubmitted(form, draft) {
    if (!draft) return;
    if (form.comment === draft.comment) form.comment = '';
    for (const [id, rows] of Object.entries(draft.rowsByAttachment)) {
        const current = form.rowsByAttachment[id];
        if (!current?.length) continue;
        const sent = new Map(rows.map(row => [row.id, JSON.stringify(row)]));
        const remaining = current.filter(row => sent.get(row.id) !== JSON.stringify(row));
        if (remaining.length !== current.length) form.rowsByAttachment[id] = remaining;
    }
}

export default {
    data: () => ({
        recoverySeq: 0,
        recovering: false,
        submitting: false,
        sendingDraft: null,
        previousDraft: null,
        disposed: false,
    }),
    props: { waitingForApproval: Boolean },
    methods: {
        restoreSupplement(draft) {
            this.rowsByAttachment = JSON.parse(JSON.stringify(draft.rowsByAttachment));
            this.rowIdCounter = draft.rowIdCounter;
            this.comment = draft.comment;
            this.onAttachmentChange(draft.selectedAttachmentId);
        },
        async initState() {
            const seq = ++this.recoverySeq;
            const appId = this.application.id;
            const scope = `application.supplement:${appId}`;
            const current = () => seq === this.recoverySeq && this.show && this.application.id === appId;
            this.resetState();
            // Закрытие формы не отменяет отправку. Не запускаем вторую проверку той же операции.
            if (this.sendingDraft) {
                this.restoreSupplement(this.sendingDraft);
                return;
            }
            const first = this.activeAttachments[0];
            if (first) this.onAttachmentChange(first.id);
            this.recovering = true;
            try {
                const draft = await restoreApplicationCommandDraft(scope);
                if (!current()) return;
                if (draft) {
                    if (!this.comment && !this.totalRows) {
                        this.previousDraft = draft;
                        this.restoreSupplement(draft);
                    }
                    if (draft.pending) {
                        const outcome = await draft.pending;
                        if (!outcome || !current()) return;
                        if (outcome.rejectedRevision) {
                            handleRejectedRevision(this, outcome.rejectedRevision);
                            return;
                        }
                        removeSubmitted(this, this.previousDraft);
                        this.previousDraft = null;
                        this.acceptSubmittedResult(outcome.result, true);
                    }
                    return;
                }
                const result = await recoverApplicationCommand(scope);
                if (result && current()) this.acceptSubmittedResult(result, Boolean(this.comment || this.totalRows));
            } catch (error) {
                if (current()) useDeletionsStore().notify({ bold: error.message, type: 'error' });
            } finally {
                if (seq === this.recoverySeq) this.recovering = false;
            }
        },
        acceptSubmittedResult(result, keepOpen = false) {
            useDeletionsStore().notify({
                prefix: result.status === SUPPLEMENT_MERGED ? 'Строки добавлены в заявку ' : 'Дополнение отправлено на согласование по заявке ',
                bold: this.application.application_number,
                type: 'success',
            });
            if (keepOpen) {
                this.resetConfirmation();
                this.$emit('submitted', result, { keepOpen: true });
            } else {
                this.$emit('submitted', result);
                this.$emit('close');
            }
        },
        async submit() {
            if (!this.canSubmit) return;
            const additions = this.buildAdditions();
            if (!additions.length) return;

            const appId = this.application.id;
            const seq = this.recoverySeq;
            const draft = snapshot(this);
            const sentRevision = this.consentGiven;
            this.sendingDraft = draft;
            this.submitting = true;
            let command, settle, outcome;
            try {
                const payload = {
                    comment: draft.comment.trim() || null, additions,
                    data_approval: true, document_revision: sentRevision,
                };
                command = await prepareApplicationCommand(`application.supplement:${appId}`, payload);
                if (!command.result) {
                    this.previousDraft = draft;
                    const pending = new Promise(resolve => { settle = resolve; });
                    rememberApplicationCommandDraft(command, draft, pending);
                }
                const result = command.result || await createSupplement(appId, { ...payload, request_idempotency_key: command.key });
                if (!result?.supplement_id || !result.number || ![SUPPLEMENT_PENDING, SUPPLEMENT_MERGED].includes(result.status)) {
                    throw new Error('Результат отправки не подтверждён. Проверь список дополнений перед новой отправкой.');
                }
                finishApplicationCommand(command, 'success');
                outcome = { result };
                if (this.disposed || appId !== this.application.id) return;
                // При сверке статуса может подтвердиться предыдущая отправка, а новая ещё не уходила.
                const keepOpen = Boolean(command.result) || seq !== this.recoverySeq || changed(this, draft);
                if (keepOpen && this.show) removeSubmitted(this, this.previousDraft);
                this.previousDraft = null;
                this.acceptSubmittedResult(result, keepOpen);
            } catch (error) {
                const documentRevisionChanged = error.status === 409 && error.documentRevisionChanged === true;
                finishApplicationCommand(command, error.status, { documentRevisionChanged });
                // Пересозданная карточка ждёт исход операции через draft.pending в том же сеансе.
                if (documentRevisionChanged) outcome = { rejectedRevision: sentRevision };
                if (this.disposed || appId !== this.application.id) return;
                if (documentRevisionChanged) return handleRejectedRevision(this, sentRevision);
                useDeletionsStore().notify({
                    bold: error.message || 'Не удалось отправить дополнение',
                    type: 'error',
                });
            } finally {
                settle?.(outcome);
                this.sendingDraft = null;
                this.submitting = false;
                if (this.show === false) this.previousDraft = null;
            }
        },
    },
};
