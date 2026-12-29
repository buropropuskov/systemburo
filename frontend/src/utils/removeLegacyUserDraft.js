// Старые формы создания сотрудника, подачи и копирования заявки писали
// черновики в localStorage. Удаляем их до входа, не читая содержимое.
export function removeLegacyUserDraft() {
  for (const key of ['newUserDraft', 'draftApplicationState', 'pendingDuplicateState']) {
    try {
      localStorage.removeItem(key)
    } catch {
      // Отказ для одного ключа не должен мешать остальным или запуску сайта.
    }
  }
}
