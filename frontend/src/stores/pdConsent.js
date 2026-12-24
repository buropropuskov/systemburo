import { defineStore } from 'pinia';
import { ref } from 'vue';
import { getConsentGate, acceptConsent } from '@/api/pdConsent';
import { acknowledgePolicy } from '@/api/acknowledgePolicy';

/**
 * Стор гейта согласия на обработку персональных данных (#1567).
 *
 * Единственный источник правды о том, нужно ли спрашивать согласие, - ответ
 * сервера (`GET /consents/gate`): он уже учитывает и выключатель запроса, и
 * пустой текст, и исключение супер-администратора. Фронт эти правила не
 * дублирует, иначе окно и серверный гейт разойдутся в том, кого закрывать.
 */
export const usePDConsentStore = defineStore('pdConsent', () => {
  // Ответ гейта получен. Пока false, окно не показываем: иначе на холодном
  // старте оно мигнёт до того, как выяснится, что согласие не требуется.
  const resolved = ref(false);
  const required = ref(false);
  const version = ref(0);
  const hash = ref('');
  const publicationId = ref(null);
  // Личный документ остаётся доступен независимо от текущего шага при входе.
  const pendingPolicy = ref(null);
  const needsReload = ref(false);
  // Когда появилась действующая редакция: показывается человеку рядом с номером.
  const versionAt = ref('');
  // HTML согласия. В system_settings он лежит СЫРЫМ (TextConstructor отдаёт
  // нефильтрованный вывод редактора наружу через v-model), поэтому рендерить
  // его можно только через sanitizeHtml - см. PDConsentOverlay.
  const html = ref('');
  const docMeta = ref(null);

  // Один промис на все конкурентные вызовы: за состоянием ходят и App.created,
  // и успешный логин, и маркер отказа из ответа API - иначе на входе уходит
  // три одинаковых GET.
  let inflight = null;
  // Поколение состояния. Ответ, начатый до смены поколения, относится к прошлой
  // сессии (вошёл другой пользователь, вышли, только что записали согласие) и
  // применять его нельзя: он вернул бы чужую редакцию текста или снятое окно.
  let generation = 0;
  // Внешний force (например, после входа) может означать смену владельца сессии.
  // Перечитывание из-за фонового 403 само по себе сессию не меняет.
  let sessionGeneration = 0;

  /** Пометить летящие запросы устаревшими и освободить место новому. */
  function invalidateInflight() {
    generation += 1;
    inflight = null;
  }

  function applyState(state) {
    needsReload.value = false;
    required.value = Boolean(state?.required);
    pendingPolicy.value = required.value && state?.policy && !state.policy_acknowledged ? state.policy : null;
    publicationId.value = state?.publication_id ?? null;
    version.value = Number(state?.version) || 0;
    hash.value = typeof state?.hash === 'string' ? state.hash : '';
    versionAt.value = typeof state?.version_at === 'string' ? state.version_at : '';
    html.value = typeof state?.text === 'string' ? state.text : '';
    docMeta.value = state?.document || null;
    resolved.value = true;
  }

  /**
   * Запрашивает состояние гейта.
   * @param {boolean} [force] перечитать, даже если состояние уже известно
   * @returns {Promise<boolean|undefined>} результат запроса, если он относился к текущей сессии
   */
  function refresh(force = false) {
    if (force) sessionGeneration += 1;
    return refreshGate(force);
  }

  async function refreshGate(force) {
    // force идёт на сервер даже поверх летящего запроса: он и означает «состояние
    // сменилось». Переиспользовать чужой промис тут нельзя - именно так ответ на
    // запрос предыдущего пользователя дописался бы в сессию следующего.
    if (force) invalidateInflight();
    else if (inflight) return inflight;
    else if (resolved.value) return;

    const startedAt = generation;
    const request = (async () => {
      try {
        const state = await getConsentGate();
        if (startedAt !== generation) return;
        applyState(state);
        return true;
      } catch {
        // Сеть или сервер недоступны: resolved НЕ поднимаем. Окно на догадке не
        // показываем (иначе первый же 502 запирает всех) и доступ на догадке не
        // открываем - его режет серверный гейт.
        if (startedAt === generation) return false;
      } finally {
        if (inflight === request) inflight = null;
      }
    })();
    inflight = request;
    return request;
  }

  function reloadShownDocument() {
    needsReload.value = true;
    pendingPolicy.value = null;
    publicationId.value = null;
    hash.value = '';
    html.value = '';
    docMeta.value = null;
    return refreshGate(true);
  }

  /**
   * Подтверждает только текущий шаг. Ошибку не глотает: показать её
   * пользователю должен вызывающий компонент, иначе клик по кнопке выглядит
   * проигнорированным.
   * @returns {Promise<void>}
   */
  async function accept() {
    if (needsReload.value) {
      if (await refreshGate(true) === false) throw new Error('Не удалось обновить документ. Попробуйте ещё раз.');
      return;
    }
    const startedAt = generation;
    const sessionAtStart = sessionGeneration;
    const policy = pendingPolicy.value;
    const shown = policy
      ? { version: policy.version, hash: policy.hash, publication_id: policy.publication_id }
      : { version: version.value, hash: hash.value };
    if (!policy && publicationId.value != null) shown.publication_id = publicationId.value;
    let state;
    try {
      state = policy ? await acknowledgePolicy(shown) : await acceptConsent(shown);
    } catch (error) {
      if (sessionAtStart !== sessionGeneration) return;
      if (error.status === 409) {
        required.value = true;
        const refreshed = await reloadShownDocument();
        if (refreshed === undefined) return;
        if (!refreshed) throw new Error('Документ изменился. Не удалось загрузить новую редакцию.', { cause: error });
      }
      throw error;
    }
    if (sessionAtStart !== sessionGeneration) return;
    if (startedAt !== generation || policy !== pendingPolicy.value ||
        (!policy && (shown.version !== version.value || shown.hash !== hash.value ||
         (shown.publication_id ?? null) !== publicationId.value))) {
      // Фоновый GET мог прочитать БД до commit подтверждения либо уже после отзыва.
      // Перечитываем один раз после успеха POST. При сетевой ошибке кнопка повторит только GET.
      if (await reloadShownDocument() === false) throw new Error('Не удалось обновить состояние согласия.');
      return;
    }
    // Летящий запрос состояния стартовал до записи согласия и вернёт required:
    // true - без сброса поколения он вернул бы окно уже согласившемуся.
    invalidateInflight();
    applyState(state);
  }

  /**
   * Поднять флаг по маркеру отказа в ответе API (403 + `consent_required`).
   * Нужен, когда требуемую редакцию подняли в другой вкладке: об этом клиент
   * узнаёт из ответа очередного запроса раньше, чем сам сходит за состоянием
   * гейта, и без флага пользователь получил бы стену отказов вместо окна.
   * Текст перечитываем сразу - показанная редакция должна быть свежей.
   *
   * Вызывается из обработчика ответов в api/client.js.
   */
  function markRequiredFromResponse() {
    required.value = true;
    resolved.value = true;
    refreshGate(true);
  }

  /** Сброс при выходе: следующий пользователь на этом устройстве спросит своё. */
  function reset() {
    // Ответ, летящий с прошлой сессии, иначе допишет состояние вышедшего юзера.
    sessionGeneration += 1;
    invalidateInflight();
    resolved.value = false;
    required.value = false;
    version.value = 0;
    publicationId.value = null;
    pendingPolicy.value = null;
    hash.value = '';
    needsReload.value = false;
    versionAt.value = '';
    html.value = '';
    docMeta.value = null;
  }

  return {
    resolved,
    required,
    pendingPolicy,
    publicationId,
    version,
    hash,
    needsReload,
    versionAt,
    html,
    docMeta,
    refresh,
    accept,
    markRequiredFromResponse,
    reset,
  };
});
