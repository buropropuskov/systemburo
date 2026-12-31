import { ref } from 'vue';
import { createCompletionSync } from './completionSync';
import { clearProgress } from './tourProgress';
import { getOnboardingStatus } from '@/api/onboarding';

/** Статус курсов одного пользователя. Номер сброса меняется независимо от версии шагов. */
export function createTourStatus(getOwner = () => null) {
  const completedByTour = ref({});
  const finishedTours = ref([]);
  const generations = ref({});
  const generationOf = key => generations.value[key] ?? 0;
  const loaded = ref(false);
  const sync = createCompletionSync(getOwner, generationOf, conflict);
  let request = 0;
  let promise = null;

  function conflict(key, generation) {
    // Даже уже начатый GET мог прочитать состояние ДО сброса.
    loaded.value = false;
    completedByTour.value[key] = null;
    finishedTours.value = finishedTours.value.filter(tour => tour !== key);
    clearProgress(getOwner(), key, generation);
    promise = null;
    void load();
  }

  function apply(data, owner) {
    const next = data?.reset_generations ?? {};
    const completed = { ...data?.completed };
    const finished = Array.isArray(data?.finished) ? [...data.finished] : [];
    for (const [key, generation] of Object.entries(next)) {
      if (!Number.isSafeInteger(generation) || generation < 0) return false;
      if (generation > generationOf(key)) clearProgress(owner, key, generation - 1);
    }
    const previous = generations.value;
    generations.value = next;
    // Сначала проверяем очередь строго по серверному ответу. Иначе своё
    // оптимистичное изменение можно принять за подтверждение и потерять повтор.
    sync.reconcile(completed, finished);
    // В пределах одного сброса сервер только повышает версию и добавляет
    // «Пройден». Фоновый GET мог стартовать раньше уже принятой отметки.
    for (const [key, version] of Object.entries(completedByTour.value)) {
      if ((previous[key] ?? 0) !== generationOf(key)) continue;
      if (version > (completed[key] ?? 0)) completed[key] = version;
      if (finishedTours.value.includes(key) && !finished.includes(key)) finished.push(key);
    }
    completedByTour.value = completed;
    finishedTours.value = finished;
    return true;
  }

  async function load() {
    if (promise) return promise;
    const owner = getOwner();
    const id = ++request;
    const current = () => id === request && owner === getOwner();
    promise = (async () => {
      try {
        const data = await getOnboardingStatus();
        if (!current()) return false;
        loaded.value = apply(data, owner);
        return loaded.value;
      } catch {
        if (current()) loaded.value = false;
        return false;
      } finally {
        if (id === request) promise = null;
      }
    })();
    return promise;
  }

  function reset() {
    request++;
    sync.reset();
    completedByTour.value = {};
    finishedTours.value = [];
    generations.value = {};
    loaded.value = false;
    promise = null;
  }

  return { completedByTour, finishedTours, loaded, load, record: sync.record, generationOf, reset };
}
