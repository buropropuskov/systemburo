import { apiRequest } from '@/api/client';
import { readApiError } from '@/utils/apiError';

export const APPROVAL_RECORDED_IN_WORK = 'Заявка уже в работе. Ваше согласование учтено.';

export async function requestApplicationAcceptance(applicationId, comment, voteSaved) {
    let errorText;
    try {
        const response = await apiRequest(`/applications/${applicationId}/take-to-work`, {
            method: 'POST',
            body: JSON.stringify({ action: 'accept', comment }),
        });
        if (response.ok) {
            return { success: true, message: 'Заявка принята в работу', type: 'success' };
        }

        errorText = readApiError(await response.text(), 'Не удалось принять заявку в работу', response.status);
        // Сохраняем контракт take-to-work, пока разные версии фронтенда могут работать одновременно.
        if (response.status === 400 && errorText === 'Application is already in work') {
            return {
                success: voteSaved,
                refresh: true,
                message: voteSaved ? APPROVAL_RECORDED_IN_WORK : 'Заявка уже в работе.',
                type: voteSaved ? 'success' : 'info',
            };
        }
    } catch {
        errorText = 'Не удалось получить ответ сервера';
    }

    return {
        success: false,
        refresh: voteSaved,
        message: `${voteSaved ? 'Ваше согласование учтено. ' : ''}Не удалось подтвердить принятие заявки: ${errorText}`,
        type: 'error',
    };
}
