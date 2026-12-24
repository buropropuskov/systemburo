import { apiRequest } from './client';
import { unwrap } from './pdConsent';

export async function acknowledgePolicy({ version, hash, publication_id }) {
  const res = await apiRequest('/consents/accept', {
    method: 'POST',
    body: JSON.stringify({ action: 'acknowledge_policy', version, hash, publication_id }),
  });
  const state = await unwrap(res, 'Не удалось сохранить ознакомление с политикой');
  if (typeof state?.required !== 'boolean') {
    throw new Error('Не удалось проверить состояние согласия. Обновите страницу.');
  }
  return state;
}
