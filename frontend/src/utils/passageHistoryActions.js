/**
 * Подписи событий в карточке истории машины и сотрудника.
 *
 * Словари были копиями внутри двух модалок, и новое действие приходилось дописывать
 * дважды - иначе в одной карточке событие показывалось по-русски, а в соседней сырым
 * кодом. Отсюда же берутся события отмены ошибочной отметки (#2437).
 */

/** Общие для машины и сотрудника действия: различаются только словом-подлежащим. */
export const PASSAGE_CORRECTION_ACTIONS = {
  passage_close: 'Учёт закрыт исправлением (не отметка выхода)',
  passage_close_revert: 'Исправление учёта отменено',
};
export function isPassageHistoryAction(item) {
  return ['entry', 'exit', 'entry_revert', 'exit_revert', 'passage_close', 'passage_close_revert'].includes(item.action_type);
}
export function correctionStatus(state) {
  return state?.last_event_kind === 'passage_close' ? 'Учёт закрыт исправлением' : '';
}
function commonActions(subject) {
  return {
    ...PASSAGE_CORRECTION_ACTIONS,
    create: `Подана заявка на ${subject === 'Автомобиль' ? 'автомобиль' : 'сотрудника'}`,
    update: 'Данные обновлены',
    data_changed: 'Данные обновлены',
    dates_changed: 'Изменён срок действия',
    delete: `${subject} удалён`,
    purge: `${subject} удалён безвозвратно`,
    activate: `${subject} введён в работу`,
    deactivate: `${subject} выведен из работы`,
    restore: `${subject} восстановлен`,
    blacklisted: 'Добавлен в чёрный список',
    unblacklisted: 'Снят с чёрного списка',
    blacklist_override: 'Пропущен несмотря на подозрение в обходе ЧС',
    blacklist_override_revoke: 'Отменено подтверждение пропуска (обход ЧС)',
    added_to_table: 'Добавлен в таблицу проходной',
    moved_between_tables: 'Перенесён между таблицами',
    unbound_from_table: 'Снят с таблицы',
  };
}

export const CAR_HISTORY_ACTIONS = {
  ...commonActions('Автомобиль'),
  entry: 'Отметил о прибытии',
  exit: 'Машина уехала',
  entry_revert: 'Отметка о прибытии отменена',
  exit_revert: 'Отметка об убытии отменена',
};

export const EMPLOYEE_HISTORY_ACTIONS = {
  ...commonActions('Сотрудник'),
  entry: 'Проход на территорию',
  exit: 'Выход с территории',
  entry_revert: 'Отметка о проходе отменена',
  exit_revert: 'Отметка о выходе отменена',
};

const DOCUMENT_CHANGE_LABELS = {
  passport_series_number: 'Изменены паспортные данные',
  patent_number: 'Изменён номер патента',
  other_permission: 'Изменено иное разрешение на работы',
};
const DOCUMENT_FIELD_LABELS = {
  passport_series_number: 'Паспортные данные',
  patent_number: 'Номер патента',
  other_permission: 'Иное разрешение на работы',
};
const HISTORY_FIELD_LABELS = {
  ...DOCUMENT_FIELD_LABELS,
  period: 'Срок действия',
  unload_places: 'Места разгрузки',
  number: 'Госномер',
  mark: 'Марка',
  organization_id: 'Организация',
  company_id: 'Компания',
  format_id: 'Формат госномера',
  user_id: 'Владелец записи',
};

export function documentHistoryChangeText(item) {
  return Object.hasOwn(DOCUMENT_CHANGE_LABELS, item?.field_name) ? DOCUMENT_CHANGE_LABELS[item.field_name] : '';
}

/**
 * Подпись события для ленты и выгрузки.
 *
 * @param {{action_type: string, field_name?: string}} item запись истории
 * @param {Record<string, string>} actions словарь раздела
 * @returns {string}
 */
export function historyActionText(item, actions) {
  const documentChange = documentHistoryChangeText(item);
  if (documentChange) return documentChange;
  const action = item?.action_type;
  if ((action === 'update' || action === 'data_changed') && item.field_name) {
    if (item.field_name === 'unload_places') return 'Изменены места разгрузки';
    const field = historyFieldLabel(item.field_name, '');
    if (field) return `Изменено поле «${field}»`;
  }
  if (Object.hasOwn(actions, action)) return actions[action];
  return action ? 'Другое действие' : '';
}

/** Table journals retain their existing delete/restore wording. */
export function tablePassageHistoryText(item, kind) {
  return historyActionText(item, { ...(kind === 'car' ? CAR_HISTORY_ACTIONS : EMPLOYEE_HISTORY_ACTIONS),
    delete: 'Удаление из таблицы', restore: 'Восстановление в таблице', purge: 'Безвозвратное удаление' });
}

/** Presentation only: stored values and audit records remain unchanged. */
export function historyFieldLabel(field, fallback = field) {
  return Object.hasOwn(HISTORY_FIELD_LABELS, field) ? HISTORY_FIELD_LABELS[field] : fallback;
}
export function historyValueText(item, value) {
  if (documentHistoryChangeText(item)) return '';
  if (item?.field_name !== 'period' || typeof value !== 'string') return value;
  return value.replace(/^individual:\s*/, 'Индивидуальный срок: ')
    .replace(/^inherit:\s*/, 'Срок вложения: ');
}
