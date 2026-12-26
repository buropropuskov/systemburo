import { useAuthStore } from '@/stores/auth';
import { usePermissionsStore } from '@/stores/permissions';

export const userEditorAccess = {
  canRevokeDevices() {
    const user = this.selectedUser;
    const auth = useAuthStore();
    const permissions = usePermissionsStore();
    return !!user?.id && !auth.isImpersonating && !auth.userPayload?.impersonated_by
      && user.username !== auth.username && !user.is_super_admin
      && (!user.is_admin || auth.isSuperAdmin)
      && permissions.hasPermission('page.admin.users')
      && permissions.hasPermission('action.devices.revoke');
  },
  // Кнопка режима «войти как пользователь» (#1912). Право - не единственное
  // условие: от имени самого себя входить некуда, а архивная и заблокированная
  // учётные записи не пускают и собственного владельца.
  canImpersonate() {
    if (!usePermissionsStore().hasPermission('user.impersonate')) return false;
    const user = this.selectedUser;
    if (!user || user.is_active === false || user.is_banned) return false;
    const auth = useAuthStore();
    if (user.username === auth.username) return false;
    // Заведомо закрытые случаи прячем, чтобы кнопка не обещала невозможного.
    // Полное правило - на бэкенде: набор прав цели клиенту неизвестен, и
    // именно бэкенд остаётся тем, кто отказывает.
    if (user.is_super_admin) return false;
    return !user.is_admin || auth.isSuperAdmin;
  },
  // Окно прав доступа целиком стоит на permission.audit.manage: этим правом на
  // бэкенде закрыты и каталог ключей, и эффективные права цели, и роли с
  // группами. Без права окно открывалось бы пустым и с чередой отказов, поэтому
  // прячем сам вход в него.
  canManageAccess() {
    return usePermissionsStore().hasPermission('permission.audit.manage');
  },
};
