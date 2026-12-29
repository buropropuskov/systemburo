import { apiRequest } from '@/api/client'

// Ввод хранится отдельно от списка. Переход на другого сотрудника не должен
// ни подтверждать адрес, ни отдавать его соседнему запросу из той же карточки.
const needsCheck = phase => ['unknown', 'different', 'hidden'].includes(phase)
const address = user => (user?.email ?? '').trim()

export default {
  data() {
    return { mailEdits: new Map() }
  },
  computed: {
    mailState() {
      const user = this.selectedUser
      const edit = this.mailEdits.get(user?.id)
      if (!edit || user?.username !== edit.username) return null
      if (edit.phase === 'saved' && (user.pd_hidden || address(user) !== edit.draft)) return null
      return edit
    },
    mailLocked() {
      const phase = this.mailState?.phase
      return needsCheck(phase) || phase === 'saving' || phase === 'checking'
    },
    profileEmail: {
      get() {
        if (this.selectedUser?.pd_hidden) return ''
        return this.mailState?.draft ?? this.selectedUser?.email ?? ''
      },
      set(value) {
        const user = this.selectedUser
        if (!user || user.pd_hidden || this.mailLocked) return
        const edit = this.mailState
        const canRevert = !edit || edit.phase === 'saved' || (edit.phase === 'draft' && !edit.mustSave)
        if (canRevert && value.trim() === address(user)) {
          this.mailEdits.delete(user.id)
          return
        }
        this.mailEdits.set(user.id, {
          username: user.username, phase: 'draft', draft: value, mustSave: !canRevert,
        })
      },
    },
    passwordMailNotes() {
      const user = this.selectedUser
      const forced = this.selectedUserIsSecurity
        ? 'Менять пароль работник поста не может - выдайте ему новый здесь.'
        : 'Пароль из этого поля нужно сменить при следующем входе.'
      if (this.mailBlocksPassword(user)) {
        return { manual: '', rotate: 'Сменить пароль можно после подтверждения адреса.' }
      }
      if (!user || user.pd_hidden) {
        return { manual: forced, rotate: 'При успешной смене пароля письмо попадёт в очередь на отправку.' }
      }
      if (!address(user)) {
        return {
          manual: 'Адрес почты не указан. Передайте пароль работнику лично. ' + forced,
          rotate: 'Для отправки письма укажите адрес почты.',
        }
      }
      return {
        manual: 'Если почта настроена, письмо с новым паролем попадёт в очередь на отправку. ' + forced,
        rotate: 'Система создаст пароль и поставит письмо в очередь на отправку.',
      }
    },
    changePasswordNote() {
      return this.passwordMailNotes.manual
    },
  },
  watch: {
    createSession: {
      flush: 'sync',
      handler() { this.mailEdits.clear() },
    },
    allUsers(list) {
      for (const [id, edit] of this.mailEdits) {
        const row = list.find(u => u.id === id && u.username === edit.username)
        if (!row || (edit.phase === 'saved' && (row.pd_hidden || address(row) !== edit.draft))) {
          this.mailEdits.delete(id)
        } else if (edit.phase === 'hidden' && !row.pd_hidden) {
          // После возврата видимости сверяем адрес из свежего списка.
          // Скрытый до этого ввод не восстанавливаем.
          this.mailEdits.set(id, { username: row.username, phase: 'unknown', draft: address(row) })
        } else if (row.pd_hidden && edit.phase !== 'hidden') {
          this.mailEdits.set(id, { username: row.username, phase: 'hidden' })
        }
      }
    },
  },
  beforeUnmount() { this.mailEdits.clear() },
  methods: {
    mailBlocksPassword(user) {
      const edit = this.mailEdits.get(user?.id)
      return !!edit && edit.username === user?.username && edit.phase !== 'saved'
    },
    finishEmail(id, edit, email, message) {
      const row = this.allUsers.find(u => u.id === id && u.username === edit.username)
      if (!row || row.pd_hidden) {
        edit.phase = 'unknown'
        return
      }
      if (this.selectedUser?.id === id && this.selectedUser.username === edit.username) {
        this.selectedUser.email = email
      }
      this.$emit('user-updated', { id, username: edit.username, email })
      this.mailEdits.set(id, { username: edit.username, phase: 'saved', draft: email, message })
    },
    async saveEmail() {
      const user = this.selectedUser
      const edit = this.mailState
      if (!edit || user.pd_hidden || !['draft', 'reconfirmed'].includes(edit.phase)) return
      const { id, username } = user
      edit.phase = 'saving'
      const email = edit.draft.trim()
      try {
        const response = await apiRequest(`/users/${username}/info`, {
          method: 'PUT',
          localServerErrors: true,
          body: JSON.stringify({ position: user.position || null, email }),
        })
        const result = await response.json().catch(() => null)
        if (this.mailEdits.get(id) !== edit) return
        if (response.ok && result === 'User info updated successfully') {
          this.finishEmail(id, edit, email, 'Адрес сохранён.')
          return
        }
        edit.phase = [400, 403, 409, 422].includes(response.status) ? 'error' : 'unknown'
      } catch {
        if (this.mailEdits.get(id) === edit) edit.phase = 'unknown'
      }
    },
    async checkEmail(restore = false) {
      const edit = this.mailState
      if (!edit || !['unknown', 'different', 'error', 'reconfirmed'].includes(edit.phase)) return
      const { id, username } = this.selectedUser
      const rejected = edit.phase === 'error'
      edit.phase = 'checking'
      try {
        // Читаем без перезагрузки открытой карточки. Она уже может принадлежать
        // другому сотруднику с собственным несохранённым вводом.
        const response = await apiRequest('/users/all?include_archived=true', {
          method: 'GET', localServerErrors: true,
        })
        const list = response.ok && await response.json()
        if (this.mailEdits.get(id) !== edit) return
        const saved = Array.isArray(list) && list.find(u => u.id === id && u.username === username)
        const row = this.allUsers.find(u => u.id === id && u.username === username)
        if (!saved || !row) {
          edit.phase = 'unknown'
          return
        }
        if (saved.pd_hidden || row.pd_hidden) {
          this.mailEdits.set(id, { username, phase: 'hidden' })
          const hidden = { pd_hidden: true, email: null, phone: null, first_name: null, last_name: null, middle_name: null }
          if (this.selectedUser?.id === id) Object.assign(this.selectedUser, hidden)
          this.$emit('user-updated', { id, username, ...hidden })
          return
        }
        if (saved.email !== null && typeof saved.email !== 'string') {
          edit.phase = 'unknown'
          return
        }
        const value = address(saved)
        const same = edit.observed === value
        if (value === edit.draft?.trim() || (restore && (rejected || same))) {
          this.finishEmail(id, edit, value, 'Адрес сверен.')
          return
        }
        // После обрыва первый GET может опередить завершение записи. Другой
        // адрес показываем как выбор только после повторного чтения.
        edit.observed = value
        edit.phase = same ? 'reconfirmed' : 'different'
      } catch {
        if (this.mailEdits.get(id) === edit) edit.phase = 'unknown'
      }
    },
  },
}
