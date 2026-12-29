<template>
  <AdminPageShell>
    <UserControl
      :all-users="allUsers"
      :refresh-users="fetchAllUsers"
      @fetch-users="fetchAllUsers"
      @user-updated="handleUserUpdated"
    />
  </AdminPageShell>
</template>

<script>
import AdminPageShell from './AdminPageShell.vue';
import UserControl from '@/components/UserControl.vue';
import { apiRequest } from '@/api/client';

/**
 * Страница /admin/users (#510): хостит кабинетный UserControl как самостоятельную
 * страницу. Логика списка вынесена из AccountComponent - держим allUsers, грузим
 * на маунте и по @fetch-users, синхронизируем запись по @user-updated. Сам
 * UserControl не меняется.
 */
export default {
  name: 'UserControlView',
  components: { AdminPageShell, UserControl },
  data() {
    return {
      allUsers: [],
      usersRequest: 0,
      mailUpdates: null,
    };
  },
  methods: {
    async fetchAllUsers() {
      // Первый запрос инициирует UserControl. Поздний ответ после сохранения
      // не должен возвращать старую роль в карточку.
      const request = ++this.usersRequest;
      // Пока читается список, карточка может подтвердить новый адрес или
      // скрытие контактов. Остальные поля, включая права, берём из списка.
      this.mailUpdates = new Map();
      try {
        // include_archived=true: UserControl фильтрует активных/архивных клиентски.
        const response = await apiRequest('/users/all?include_archived=true', { method: 'GET' });
        if (!response.ok) {
          console.error('Не удалось загрузить пользователей:', response.status);
          return;
        }
        const data = await response.json();
        if (!Array.isArray(data)) {
          // success:false приходит c HTTP 200 -> response.ok не ловит, проверяем форму.
          console.error('Не удалось загрузить пользователей:', data?.message || data);
          return;
        }
        if (request !== this.usersRequest) return;
        this.allUsers = data.map(user => {
          const saved = this.mailUpdates.get(user.id);
          const contact = !user.pd_hidden && saved?.username === user.username ? saved : null;
          return { ...user, ...contact, newPassword: '' };
        });
        return this.allUsers;
      } catch (error) {
        console.error('Ошибка сети при загрузке пользователей:', error);
      } finally {
        if (request === this.usersRequest) this.mailUpdates = null;
      }
    },
    handleUserUpdated(updatedUser) {
      const index = this.allUsers.findIndex(u => u.username === updatedUser.username);
      if (index !== -1 && (updatedUser.id == null || this.allUsers[index].id === updatedUser.id)) {
        if (updatedUser.id != null && Object.hasOwn(updatedUser, 'email')) {
          this.mailUpdates?.set(updatedUser.id, updatedUser);
        }
        this.allUsers[index] = { ...this.allUsers[index], ...updatedUser };
      }
    },
  },
};
</script>

<style scoped>
/* UserControl сверстан под кабинетную карточку с фикс-высотой тела (258px).
   На full-height странице тянем мастер-детейл и тело таблицы на высоту карточки
   (flex-grow у .users-body уже есть в компоненте) - чтобы не оставался пустой
   хвост снизу. Сам компонент не трогаем, оверрайд скоуплен на /admin/users. */
:deep(.users-container) {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  height: auto;
}

:deep(.users-body) {
  height: auto;
  max-height: none;
}
</style>
