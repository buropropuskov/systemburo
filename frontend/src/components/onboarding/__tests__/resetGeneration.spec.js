import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { getOnboardingStatus, markOnboardingComplete } from '@/api/onboarding';
import { createProgressTracker, readProgress, saveProgress } from '../tourProgress';
import { createTourStatus } from '../tourStatus';
import { TOURS } from '../tours';

vi.mock('@/api/onboarding', () => ({
  getOnboardingStatus: vi.fn(),
  markOnboardingComplete: vi.fn(),
}));

const user = TOURS.find(tour => tour.key === 'user');
const guard = TOURS.find(tour => tour.key === 'guard');
const pending = 'ob:pending:7:user';
const status = generation => ({
  completed: { user: null, guard: guard.version },
  finished: ['guard'],
  reset_generations: { user: generation, guard: 0 },
});

describe('сброс курса администратором', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => String(++id) });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it.each([true, false])('после сброса удаляет старую очередь без номера и позицию только этого курса (finished=%s)', async finished => {
    const state = createTourStatus(() => 7);
    const legacy = { version: user.version, at: Date.now(), finished };
    localStorage.setItem(pending, JSON.stringify(legacy));
    localStorage.setItem('ob:progress:7:user', JSON.stringify({ ...legacy, index: 4, onScreen: true }));
    saveProgress(7, 'guard', 2);
    saveProgress(8, 'user', 3);
    getOnboardingStatus.mockResolvedValue(status(1));
    expect(await state.load()).toBe(true);
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    expect(localStorage.getItem(pending)).toBeNull();
    expect(readProgress(7, 'user')).toMatchObject({ index: 0, interrupted: false });
    expect(readProgress(7, 'guard').index).toBe(2);
    expect(readProgress(8, 'user').index).toBe(3);
    expect(state.completedByTour.value).toEqual({ user: null, guard: guard.version });
    expect(state.finishedTours.value).toEqual(['guard']);
  });

  it('повторяет отправку после потери связи только до следующего сброса', async () => {
    const state = createTourStatus(() => 7);
    getOnboardingStatus.mockResolvedValue(status(1));
    markOnboardingComplete.mockRejectedValue(new Error('offline'));
    await state.load();
    state.record(user, true, 1);
    await flushPromises();
    await state.load();
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
    expect(markOnboardingComplete).toHaveBeenLastCalledWith('user', user.version, true, 1);
    expect(state.finishedTours.value).toContain('user');
    getOnboardingStatus.mockResolvedValue(status(2));
    await state.load();
    state.record(user, true, 1);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(2);
    expect(state.finishedTours.value).toEqual(['guard']);
    expect(localStorage.getItem(pending)).toBeNull();
    markOnboardingComplete.mockResolvedValue(undefined);
    state.record(user, true, 2);
    expect(markOnboardingComplete).toHaveBeenLastCalledWith('user', user.version, true, 2);
  });

  it('при 409 запрашивает актуальный статус и игнорирует ответ, запрошенный до сброса', async () => {
    const state = createTourStatus(() => 7);
    let resolveOld;
    getOnboardingStatus.mockResolvedValueOnce(status(1))
      .mockReturnValueOnce(new Promise(resolve => { resolveOld = resolve; }))
      .mockResolvedValueOnce(status(2));
    await state.load();
    saveProgress(7, 'user', 3, true, undefined, true, 1);
    const old = state.load();
    markOnboardingComplete.mockRejectedValueOnce({ status: 409 });
    state.record(user, false, 1);
    await flushPromises();
    resolveOld(status(1));
    expect(await old).toBe(false);
    expect(state.generationOf('user')).toBe(2);
    expect(state.loaded.value).toBe(true);
    expect(localStorage.getItem(pending)).toBeNull();
    expect(readProgress(7, 'user').index).toBe(0);
    expect(markOnboardingComplete).toHaveBeenCalledTimes(1);
  });

  it('запоздалый 409 после смены пользователя не сбрасывает новый курс', async () => {
    let owner = 7;
    const state = createTourStatus(() => owner);
    let rejectOld;
    markOnboardingComplete.mockReturnValueOnce(new Promise((_, reject) => { rejectOld = reject; }));
    state.record(user, true, 0);
    state.reset();
    owner = 8;
    saveProgress(8, 'user', 3);
    getOnboardingStatus.mockResolvedValue(status(0));
    await state.load();
    rejectOld({ status: 409 });
    await flushPromises();
    expect(getOnboardingStatus).toHaveBeenCalledTimes(1);
    expect(readProgress(8, 'user').index).toBe(3);
    expect(state.loaded.value).toBe(true);
  });

  it('старая вкладка не читает и не перезаписывает новые шаг и отметку соседней вкладки', async () => {
    const state = createTourStatus(() => 7);
    const tracker = createProgressTracker(() => 7, () => false, state.generationOf);
    getOnboardingStatus.mockResolvedValue(status(1));
    await state.load();
    saveProgress(7, 'user', 4, true, undefined, false, 2);
    const fresh = JSON.stringify({ version: user.version, at: Date.now(), finished: false, resetGeneration: 2 });
    localStorage.setItem(pending, fresh);
    await state.load();
    expect(tracker.has('user')).toBe(false);
    expect(tracker.interrupted([user])).toBeNull();
    tracker.save('user', 5, true, undefined, 1);
    tracker.clear('user', 1);
    state.record(user, true, 1);
    expect(markOnboardingComplete).not.toHaveBeenCalled();
    expect(localStorage.getItem(pending)).toBe(fresh);
    getOnboardingStatus.mockResolvedValue(status(2));
    await state.load();
    expect(tracker.resumeIndex('user')).toBe(4);
    expect(markOnboardingComplete).toHaveBeenCalledWith('user', user.version, false, 2);
  });
});
