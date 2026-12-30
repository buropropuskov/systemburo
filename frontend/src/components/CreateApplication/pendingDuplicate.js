import { onBeforeUnmount, onScopeDispose, watch } from 'vue'
import { defineStore } from 'pinia'
import { useAuthStore } from '@/stores/auth'

// Одноразовая передача между карточкой и формой в рамках одной вкладки.
// Содержимое остаётся в замыкании, вне сериализуемого состояния Pinia.
const useTransfer = defineStore('pendingApplicationDuplicate', () => {
  const auth = useAuthStore()
  let draft = null
  let request = null
  let offRoute, offError

  function clear() {
    const previous = request
    request = null
    previous?.abort()
    draft = null
    offRoute?.()
    offError?.()
    offRoute = offError = null
  }

  // Смена access-токена в той же сессии не должна прерывать загрузку.
  watch([
    () => auth.userId,
    () => auth.userPayload?.sid,
    () => auth.userPayload?.session_user_id,
    () => auth.userPayload?.impersonated_by,
    () => auth.impersonation?.id,
  ], clear, { flush: 'sync' })
  onScopeDispose(clear)

  function begin() {
    clear()
    const ownerId = auth.userId
    if (!auth.isAuthenticated || !Number.isSafeInteger(ownerId) || ownerId < 1) return null
    const controller = new AbortController()
    request = controller
    const current = () => request === controller && auth.userId === ownerId && auth.isAuthenticated
    const cancel = () => { if (request === controller) clear() }
    function commit(value, router) {
      if (!current() || !value || (value.ownerId != null && value.ownerId !== ownerId)) return false
      // Снимаем копию с реактивных строк исходной карточки.
      draft = JSON.parse(JSON.stringify({ ...value, ownerId }))
      request = null
      if (router) {
        offRoute = router.afterEach((to, from, failure) => {
          if (failure || to.name !== 'NewApplication') clear()
        })
        offError = router.onError(clear)
      }
      return true
    }
    return { current, cancel, commit, signal: controller.signal }
  }

  function take() {
    const result = auth.isAuthenticated && draft?.ownerId === auth.userId ? draft : null
    clear()
    return result
  }

  return { begin, take, clear }
})

export function putPendingDuplicate(draft) {
  return useTransfer().begin()?.commit(draft) ?? false
}

export function takePendingDuplicate() {
  return useTransfer().take()
}

export function clearPendingDuplicate() {
  useTransfer().clear()
}

// Счётчик общий для всех вложений одного типа. Предварительные строки
// уже занимают номера, а после удаления счётчик может опережать список.
export function nextDraftRowId(rowsByAttachment, saved) {
  let next = Number.isSafeInteger(saved) && saved > 0 ? saved : 1
  for (const rows of Object.values(rowsByAttachment)) {
    for (const { id } of rows) {
      if (Number.isSafeInteger(id) && id >= next) next = id + 1
    }
  }
  return next
}

// Закрытая карточка больше не может передать запоздавший ответ. После
// успешного commit её размонтирование уже не отменяет переход к форме.
export function useDuplicateSource(props) {
  let active
  const cancelDuplicate = () => { active?.cancel(); active = null }
  onBeforeUnmount(cancelDuplicate)
  watch(() => props.application?.id, cancelDuplicate, { flush: 'sync' })
  function beginDuplicate() {
    cancelDuplicate()
    if (props.mode !== 'user' || props.currentUserId !== useAuthStore().userId) return null
    active = useTransfer().begin()
    return active
  }
  return { beginDuplicate, cancelDuplicate }
}
