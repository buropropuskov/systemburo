import { confirmState, resolveDirtyConfirm } from '@/utils/dirtyTracker'

// «Сохранить все изменения» перед уходом из карточки организации.
export async function saveOrganizationChanges(card) {
  const pendingLeave = confirmState.resolve
  if (card.isAddDirty) await card.submitAdd()
  if (card.isDetailsDirty) await card.saveSelectedName()
  if ((card.placesDirty && await card.$refs.places?.saveUnloadPlaces() === false)
    || (card.tablesDirty && await card.$refs.tables?.saveOrganizationTables() === false)
    || (card.responsiblesDirty && await card.$refs.responsibles?.saveResponsibleUsers() === false)) {
    // Сверка могла снять признак изменений. Отменяем только исходный переход
    // и сообщаем saveAllDirty об отказе, чтобы не продолжать сохранение.
    if (pendingLeave && pendingLeave === confirmState.resolve) resolveDirtyConfirm(false)
    throw new Error('Не удалось сохранить привязки организации')
  }
}
