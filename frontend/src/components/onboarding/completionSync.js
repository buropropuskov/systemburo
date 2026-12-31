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

function parse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function createCompletionSync(getOwner, generationOf, onConflict) {
  const sending = new Set();
  let session = 0;

  async function send(tour, finished, generation, owner, raw) {
    if (raw && sending.has(raw)) return;
    if (raw) sending.add(raw);
    const current = session;
    const key = keyOf(owner, tour.key);
    try {
      if (generation === 0) await markOnboardingComplete(tour.key, tour.version, finished);
      else await markOnboardingComplete(tour.key, tour.version, finished, generation);
      forget(key, raw);
    } catch (error) {
      // При потере связи ждём следующей загрузки статуса. Отметку до сброса
      // повторять нельзя даже после успешного обновления номера.
      if (error?.status !== 409) return;
      forget(key, raw);
      if (current === session && getOwner() === owner && generationOf(tour.key) === generation) {
        onConflict(tour.key, generation);
      }
    } finally {
      sending.delete(raw);
    }
  }

  function record(tour, finished, generation = 0) {
    if (generationOf(tour.key) !== generation) return;
    const owner = getOwner();
    const key = keyOf(owner, tour.key);
    let raw = null;
    if (owner) {
      const queued = parse(read(key));
      if (queued?.resetGeneration > generation) return;
      try {
        raw = JSON.stringify({ version: tour.version, finished, resetGeneration: generation, at: Date.now(), id: crypto.randomUUID() });
        localStorage.setItem(key, raw);
      } catch {
        // Без постоянной записи всё равно отправляем отметку.
      }
    }
    void send(tour, finished, generation, owner, raw);
  }

  function reconcile(completed, finished) {
    const owner = getOwner();
    if (!owner) return;
    for (const tour of TOURS) {
      const key = keyOf(owner, tour.key);
      const raw = read(key);
      if (!raw) continue;
      const item = parse(raw);
      const generation = generationOf(tour.key);
      // Вторая вкладка могла уже записать отметку после следующего сброса.
      if (item?.resetGeneration > generation) continue;
      const known = completed[tour.key];
      if ((item?.resetGeneration ?? 0) !== generation || item?.version !== tour.version || typeof item.finished !== 'boolean'
        || !Number.isFinite(item.at) || Date.now() - item.at > MAX_AGE
        || known > tour.version || (known === tour.version && (!item.finished || finished.includes(tour.key)))) {
        forget(key, raw);
        continue;
      }
      completed[tour.key] = tour.version;
      if (item.finished && !finished.includes(tour.key)) finished.push(tour.key);
      void send(tour, item.finished, generation, owner, raw);
    }
  }

  return { record, reconcile, reset: () => { session++; } };
}
