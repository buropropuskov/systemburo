import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from '../client';
import {
  assignGroupToUser, setUserAdmin, setUserRole, unassignGroupFromUser, updateUserPermissions,
} from '../permissions';

vi.mock('../client', () => ({ apiRequest: vi.fn() }));

describe.each([
  ['администратор', () => setUserAdmin(42, true), { updated: true }],
  ['роль', () => setUserRole(42, 2), { updated: true }],
  ['назначение группы', () => assignGroupToUser(42, 9), { assigned: true }],
  ['снятие группы', () => unassignGroupFromUser(42, 9), { unassigned: true }],
  ['личные права', () => updateUserPermissions(42, { permissions: [] }), 'ok'],
])('подтверждение записи – %s', (_, write, receipt) => {
  it('требует успешный HTTP-статус и подтверждение конкретной операции', async () => {
    apiRequest.mockResolvedValueOnce(Response.json(receipt));
    await expect(write()).resolves.toEqual(receipt);
    for (const [status, data] of [[403, receipt], [503, { message: 'Отказ' }], [200, { message: 'Ошибка' }], [200, {}]]) {
      apiRequest.mockResolvedValueOnce(Response.json(data, { status }));
      await expect(write()).rejects.toThrow();
    }
  });
});
