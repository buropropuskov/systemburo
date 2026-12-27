import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { usePermissionsStore } from '@/stores/permissions';
import { useInfiniteList } from './useInfiniteList';

const scopes = ['organization', 'company', 'all_system'];

// Доступ к странице не даёт права запрашивать её строки. Смена прав может
// произойти и без навигации, в том числе во время поиска или догрузки.
export function useRegistryAccess(entity, perPage) {
  const permissions = usePermissionsStore();
  const registryEpoch = ref(0);
  const denied = ref(false);
  const read = computed(() => permissions.hasPermission(`entity.${entity}.read`));
  const available = computed(() => scopes.filter(key => permissions.hasPermission(`section.registry.${key}`)));
  const canReadRegistry = computed(() => read.value && !denied.value);
  // Состав и маски полей определяет сервер. После изменения режима или
  // права на документы перечитываем строки вместе с documents_hidden.
  const projection = computed(() => canReadRegistry.value ? {
    mode: permissions.mode,
    documents: entity === 'employees' && permissions.hasPermission('detail.documents'),
    scopes: ['user', ...available.value],
  } : null);
  const infiniteList = useInfiniteList({ perPage, onError: onRegistryError });
  let refreshing = false;

  function onRegistryError(error) {
    if (error?.status !== 403 || !canReadRegistry.value) return;
    // Убираем строки сразу, даже когда в хранилище ещё есть старое разрешение.
    // Не повторяем отказавший запрос в цикле при неизменившихся правах.
    denied.value = true;
    refreshing = true;
    permissions.fetchPermissions(true).finally(() => { refreshing = false; });
  }

  watch([read, () => available.value.join(',')], () => { denied.value = false; }, { flush: 'sync' });
  watch(() => permissions.fetchedAt, () => {
    if (!refreshing) denied.value = false;
  });

  function startRegistry(view) {
    function invalidate() {
      ++registryEpoch.value;
      ++view.fetchSeq;
      clearTimeout(view.searchTimeout);
      infiniteList.clear();
      view.loading = false;
      view.showScopeSheet = view.showRegistryLog = false;
      view.closeApplicationDetail();
      view.closeModal();
      view.clearRegistryDetails();
      view.cancelRegistryDelete();
    }
    onBeforeUnmount(invalidate);
    watch(() => permissions.hasPermission(`entity.${entity}.write`), allowed => {
      if (!allowed) view.closeModal();
    }, { flush: 'sync' });
    watch(() => permissions.hasPermission(`entity.${entity}.delete`), allowed => {
      if (!allowed) view.cancelRegistryDelete();
    }, { flush: 'sync' });
    watch(projection, (next, previous) => {
      if (previous && next && previous.mode === next.mode && previous.documents === next.documents
          && previous.scopes.every(key => next.scopes.includes(key))) return;
      if (previous) invalidate();
      if (!next?.scopes.includes(view.currentFilter)) view.currentFilter = 'user';
      if (previous?.mode !== next?.mode) view.ownershipInfo = null;
      if (!next) {
        view.loading = false;
        return;
      }
      // Отзыв обрабатываем сразу. После выдачи ждём обновления всех полей
      // (режим, назначения, личные запреты) в хранилище прав.
      const epoch = registryEpoch.value;
      if (previous === undefined) view.loadRegistry(epoch);
      else nextTick(() => { if (epoch === registryEpoch.value && canReadRegistry.value) view.loadRegistry(epoch); });
    }, { immediate: true, flush: 'sync' });
  }

  return { infiniteList, canReadRegistry, registryEpoch, startRegistry, onRegistryError };
}
