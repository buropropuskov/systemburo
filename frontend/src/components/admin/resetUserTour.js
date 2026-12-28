import { resetOnboardingForUser } from '@/api/onboarding';
import { TOURS } from '@/components/onboarding/tours';
import { useUiStore } from '@/stores/ui';
import { useDeletionsStore } from '@/stores/deletions';

/**
 * Сброс прохождения обучения пользователю. Пустой ключ = все туры сразу.
 *
 * @param {object} user
 * @param {string} tourKey ключ тура из реестра либо '' для сброса всех
 */
export async function resetUserTour(user, tourKey) {
  if (tourKey === null || tourKey === undefined) return;
  const tourTitle = TOURS.find((t) => t.key === tourKey)?.title || '';
  const scope = tourTitle ? `отметку о прохождении курса «${tourTitle}»` : 'отметки о прохождении всех курсов';
  const ok = await useUiStore().confirm({
    title: 'Сброс обучения',
    message: `Снять ${scope} у сотрудника «${user.username}»? Доступные курсы можно открыть в меню «Обучение».`,
    confirmText: tourTitle ? 'Снять отметку' : 'Снять отметки',
    cancelText: 'Отмена',
    danger: false,
  });
  if (!ok) return;
  try {
    await resetOnboardingForUser(user.username, tourKey || undefined);
    useDeletionsStore().notify({
      prefix: 'У сотрудника ',
      bold: user.username,
      suffix: tourTitle ? ` снята отметка о прохождении курса «${tourTitle}».` : ' сняты отметки о прохождении всех курсов.',
    });
  } catch (error) {
    useDeletionsStore().notify({ prefix: 'Не удалось сбросить обучение: ', bold: error?.message || 'ошибка', type: 'error' });
  }
}
