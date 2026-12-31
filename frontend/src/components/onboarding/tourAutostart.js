/**
 * Кому и когда обучение поднимается само.
 *
 * Два случая. Первый - первый вход: человек ещё не видел своего тура, и мы
 * показываем его на «Обзоре и новостях», где начинаются все сценарии. Второй -
 * обучение, прерванное перезагрузкой страницы: его никто не закрывал, поэтому
 * возвращаем с того же шага. Тур, закрытый руками («Продолжить позже», Esc,
 * «Пропустить»), сам не всплывает - за ним человек приходит через меню.
 *
 * @param {object} store стор онбординга
 * @param {() => string} getPath текущий путь роутера
 * @returns {() => Promise<void>}
 */
export function createAutostart(store, getPath) {
  return async function maybeAutostart() {
    if (store.isActive || getPath() !== '/news' || !store.canShowTour) return;
    // Права, тип пользователя и роль в согласовании гейтят туры и приезжают
    // своими запросами - без ожидания выбор шёл бы по неполному списку.
    const identity = store.contextIdentity();
    // Пока вкладка была на другой странице, курс могли сбросить с другого устройства.
    const [selection] = await Promise.all([store.ensureSelectionContext(), store.loadStatus()]);
    // Перепроверяем после ожидания: статус мог не загрузиться, человек - уйти со
    // страницы или запустить тур сам, а гейт согласия - доехать ответом (#1567).
    if (selection.status !== 'ready' || identity !== store.contextIdentity()) return;
    if (!store.statusLoaded || store.isActive || getPath() !== '/news') return;
    if (!store.canShowTour) return;

    const automatic = store.pickAutostartTour();
    // В старых записях нет способа запуска. Выбор первого тура с тех пор мог
    // измениться: после Esc нельзя подменять прерванный тур другим.
    const cut = store.interruptedTour(store.availableTours, Boolean(automatic));
    const tour = cut || automatic;
    if (!tour) return;
    const prepared = await store.prepareTour(tour.key);
    if (prepared.status !== 'ready' || identity !== store.contextIdentity() || store.isActive
      || !store.canShowTour || getPath() !== '/news') return;
    // После перезагрузки Esc должен так же погасить первый показ, как до неё.
    store.start({ tour: tour.key, manual: cut?.manual ?? false });
  };
}
