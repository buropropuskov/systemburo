import { describe, it, expect } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { usePermissionsStore } from '../permissions'

describe('Отзыв доступа устройств', () => {
  it('требует персонального допуска администратора и права управления пользователями', () => {
    setActivePinia(createPinia())
    const store = usePermissionsStore()
    const key = 'action.devices.revoke'
    store.mode = 'admin'
    expect(store.hasPermission(key)).toBe(false)
    store.effective[key] = { value: 'allow', source: 'group' }
    expect(store.hasPermission(key)).toBe(false)
    store.effective[key] = { value: 'allow', source: 'override' }
    expect(store.hasPermission(key)).toBe(true)
    store.denied.add('page.admin.users')
    expect(store.hasPermission(key)).toBe(false)
    store.denied.clear()
    store.mode = 'normal'
    expect(store.hasPermission(key)).toBe(false)
    store.mode = 'super'
    expect(store.hasPermission(key)).toBe(true)
    store.denied.add(key)
    expect(store.hasPermission(key)).toBe(false)
  })
})
