import { describe, it, expect, beforeEach, vi } from 'vitest'

vi.mock('@/api/client', () => ({
  apiRequest: vi.fn(),
}))
import { apiRequest } from '@/api/client'
import { getConsentGate, acceptConsent } from '../pdConsent'
import { acknowledgePolicy } from '../acknowledgePolicy'

function okJson(payload) {
  return { ok: true, status: 200, json: vi.fn().mockResolvedValue(payload) }
}
// Ошибку envelope client.js уже переложил из `error` в `message` - обёртка
// обязана читать именно его, а не res.text().
function errJson(message, status = 400) {
  return { ok: false, status, json: vi.fn().mockResolvedValue({ message }) }
}

describe('api/pdConsent - гейт согласия (#1567)', () => {
  beforeEach(() => vi.clearAllMocks())

  describe('getConsentGate', () => {
    it('GET /consents/gate отдаёт состояние гейта целиком', async () => {
      const state = {
        required: true,
        version: 3,
        text: '<p>Согласие</p>',
        document: { stored_name: 'a.pdf', file_name: 'Согласие.pdf' },
      }
      apiRequest.mockResolvedValue(okJson(state))

      const data = await getConsentGate()

      expect(apiRequest).toHaveBeenCalledWith('/consents/gate')
      expect(data).toEqual(state)
    })

    it('бросает с сообщением сервера', async () => {
      apiRequest.mockResolvedValue(errJson('Сервис недоступен', 503))
      await expect(getConsentGate()).rejects.toThrow('Сервис недоступен')
    })

    it('без разбираемого тела бросает свой текст, а не падает на json()', async () => {
      apiRequest.mockResolvedValue({
        ok: false,
        status: 502,
        json: vi.fn().mockRejectedValue(new SyntaxError('unexpected token')),
      })
      await expect(getConsentGate()).rejects.toThrow(
        'Не удалось проверить согласие на обработку данных',
      )
    })
  })

  describe('acceptConsent', () => {
    it('различает ознакомление и согласие с одинаковой редакцией и текстом', async () => {
      apiRequest.mockResolvedValue(okJson({ required: true, policy_acknowledged: true }))
      const revision = { version: 3, hash: 'a'.repeat(64), publication_id: 10 }
      await acknowledgePolicy(revision)
      await acceptConsent({ ...revision, publication_id: 11 })
      const [ack, grant] = apiRequest.mock.calls
      expect(ack[0]).toBe('/consents/accept')
      expect(ack[1].method).toBe('POST')
      expect(JSON.parse(ack[1].body)).toEqual({ ...revision, action: 'acknowledge_policy' })
      expect(JSON.parse(grant[1].body)).toEqual({ ...revision, publication_id: 11 })
    })

    it('ответ без состояния после ознакомления не открывает доступ', async () => {
      apiRequest.mockResolvedValue(okJson({}))
      await expect(acknowledgePolicy({ version: 1, hash: 'h', publication_id: 1 })).rejects.toThrow('состояние')
    })

    it('POST /consents/accept передаёт версию и хеш показанного текста', async () => {
      apiRequest.mockResolvedValue(okJson({ required: false, version: 3, text: '<p>x</p>' }))

      const revision = { version: 3, hash: 'a'.repeat(64) }
      const data = await acceptConsent(revision)

      expect(apiRequest).toHaveBeenCalledWith('/consents/accept', { method: 'POST', body: JSON.stringify(revision) })
      expect(data.required).toBe(false)
    })

    it('бросает с сообщением сервера', async () => {
      apiRequest.mockResolvedValue(errJson('Пользователь не найден', 401))
      await expect(acceptConsent({version: 1, hash: 'x'})).rejects.toThrow('Пользователь не найден')
    })
    it('сохраняет статус конфликта редакции', async () => {
      apiRequest.mockResolvedValue(errJson('Документ изменился', 409))
      await expect(acceptConsent({ version: 1, hash: 'a'.repeat(64) })).rejects.toMatchObject({status: 409})
    })
  })
})
