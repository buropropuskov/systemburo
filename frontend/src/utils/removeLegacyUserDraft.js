// Удаляем запись старой версии до входа, не читая содержимое и не затрагивая другие ключи.
export function removeLegacyUserDraft() {
  try {
    localStorage.removeItem('newUserDraft')
  } catch {
    // Браузер может запретить доступ к хранилищу. Повторим при следующем запуске.
  }
}
