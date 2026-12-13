import { markOnboardingComplete } from '@/api/onboarding';
import { TOURS } from './tours';

const MAX_AGE = 14 * 24 * 60 * 60 * 1000;
const keyOf = (owner, tour) => `ob:pending:${owner}:${tour}`;

function read(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function forget(key, raw) {
  try {
    if (raw && read(key) === raw) localStorage.removeItem(key);
  } catch {
    // Хранилище браузера может быть недоступно.
  }
}

export function createCompletionSync(getOwner) {
  const sending = new Set();

  async function send(tour, finished, key, raw) {
    if (raw && sending.has(raw)) return;
    if (raw) sending.add(raw);
    try {
      await markOnboardingComplete(tour.key, tour.version, finished);
      forget(key, raw);
    } catch {
      // Повторяем только при следующей успешной загрузке статуса этого пользователя.
    } finally {
      sending.delete(raw);
    }
  }

  function record(tour, finished) {
    const owner = getOwner();
    const key = keyOf(owner, tour.key);
    let raw = null;
    if (owner) {
      try {
        raw = JSON.stringify({ version: tour.version, finished, at: Date.now(), id: crypto.randomUUID() });
        localStorage.setItem(key, raw);
      } catch {
        // Без постоянной записи всё равно отправляем отметку.
      }
    }
    void send(tour, finished, key, raw);
  }

  function reconcile(completed, finished) {
    const owner = getOwner();
    if (!owner) return;
    for (const tour of TOURS) {
      const key = keyOf(owner, tour.key);
      const raw = read(key);
      if (!raw) continue;
      let item;
      try {
        item = JSON.parse(raw);
      } catch {
        forget(key, raw);
        continue;
      }
      const known = completed[tour.key];
      if (item?.version !== tour.version || typeof item.finished !== 'boolean'
        || !Number.isFinite(item.at) || Date.now() - item.at > MAX_AGE
        || known > tour.version || (known === tour.version && (!item.finished || finished.includes(tour.key)))) {
        forget(key, raw);
        continue;
      }
      completed[tour.key] = tour.version;
      if (item.finished && !finished.includes(tour.key)) finished.push(tour.key);
      void send(tour, item.finished, key, raw);
    }
  }

  return { record, reconcile };
}
