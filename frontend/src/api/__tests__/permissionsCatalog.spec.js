import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../client';
import { getPermissionCatalog } from '../permissions';

vi.mock('../client', () => ({ apiRequest: vi.fn() }));

describe('Каталог редакторов прав', () => {
  it('оставляет доступ к данным и убирает четыре ограничения переходов', async () => {
    const navigation = ['page.cars', 'page.employees', 'page.personal_cabinet', 'page.news', 'page.center']
      .map(key => ({ key, category: 'Навигация' }));
    const data = { key: 'entity.employees.read', category: 'Сотрудники и автомобили' };
    const raw = [...navigation, data];
    apiRequest.mockResolvedValueOnce({ json: async () => raw });
    const nodes = await getPermissionCatalog();
    expect(apiRequest).toHaveBeenCalledWith('/permissions/catalog');
    expect(nodes.filter(n => n.category === 'Навигация')).toEqual([navigation[4]]);
    expect(nodes).toEqual([
      expect.objectContaining({ key: 'page.personal_cabinet', display_name: 'Заявки в общем поиске' }),
      expect.objectContaining({ key: 'page.news', display_name: 'Поиск публикаций и подробности уведомлений' }),
      navigation[4], data,
    ]);
    expect(navigation.every(n => n.category === 'Навигация')).toBe(true);
  });

  it('не превращает отказ в пустой каталог, который можно сохранить', async () => {
    const error = { success: false };
    apiRequest.mockResolvedValueOnce({ json: async () => error });
    expect(await getPermissionCatalog()).toBe(error);
  });
});
