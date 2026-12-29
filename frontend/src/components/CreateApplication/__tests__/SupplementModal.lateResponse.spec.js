import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, shallowMount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { useAuthStore } from '@/stores/auth';
import { useDeletionsStore } from '@/stores/deletions';
import ApplicationDetail from '../../ApplicationDetail/ApplicationDetail.vue';
import ApplicationConfirmation from '../ApplicationConfirmation.vue';
import SupplementModal from '../SupplementModal.vue';

vi.mock('@/router', () => ({ default: { push: vi.fn(), currentRoute: { value: { path: '/' } } } }));
vi.mock('@/api/attachment-templates', () => ({ getFieldConfig: async () => ({ base: [], custom: [] }) }));

const application = { id: 42, application_number: 'Т-42' };
const attachment = { id: 14, unique_attachment_id: 103, attachment_type: 'items', attachment_display_name: 'ТМЦ' };
const ok = data => Response.json({ success: true, data });

describe('SupplementModal — ответ после повторного открытия', () => {
  let wrapper, detail, notify, posts, finish, statusResult;
  const control = id => wrapper.get('[data-testid="supplement-' + id + '"]');

  async function fill(comment, itemName) {
    await control('comment').setValue(comment);
    wrapper.getComponent({ name: 'ItemsForm' }).vm.$emit('items-added', [{ itemName, quantity: 2 }]);
    await wrapper.vm.$nextTick();
  }

  async function confirmAndClick() {
    wrapper.getComponent(ApplicationConfirmation).vm.$emit('update:modelValue', { version: 1, hash: 'current' });
    await wrapper.vm.$nextTick();
    await control('submit').trigger('click');
    await flushPromises();
  }

  function openModal() {
    return shallowMount(SupplementModal, {
      props: {
        show: true, application, attachments: [attachment],
        onClose: () => { detail.showSupplementModal = false; },
        onSubmitted: (...args) => ApplicationDetail.methods.onSupplementSubmitted.apply(detail, args),
      },
      global: { stubs: { teleport: true } },
    });
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2030-07-01T07:00:00Z'));
    // Настоящие команды и хранилище вкладки. Синхронный SHA-256 позволяет
    // дождаться восстановления формы через flushPromises без таймеров.
    let nonce = 0;
    vi.stubGlobal('crypto', {
      subtle: { digest: async (_, bytes) => createHash('sha256').update(bytes).digest() },
      getRandomValues: bytes => bytes.fill(++nonce),
    });
    setActivePinia(createPinia());
    useAuthStore().setTokens('test.' + btoa(JSON.stringify({ user_id: 7 })) + '.test');
    notify = vi.spyOn(useDeletionsStore(), 'notify').mockImplementation(() => {});
    posts = [];
    statusResult = { state: 'unknown' };
    const response = new Promise(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (url, options) => {
      if (url.endsWith('/applications/operations/status')) return ok(statusResult);
      if (!url.endsWith('/applications/42/supplements') || options.method !== 'POST') throw new Error('Неожиданный запрос');
      posts.push(JSON.parse(options.body));
      if (posts.length > 1) return ok({ supplement_id: 6, number: 2, status: 'merged' });
      return response;
    }));

    // Карточка реагирует на оба события, каждое может закрыть окно.
    detail = {
      showSupplementModal: true, applicationData: application,
      loadApplicationDetails: vi.fn(), $refs: {}, $emit: vi.fn(),
    };
    wrapper = openModal();
    await flushPromises();
    await fill('Первый комментарий', 'Кабель');
    await confirmAndClick();
    expect(posts).toHaveLength(1);
    expect(posts[0].additions[0].items).toMatchObject([{ name: 'Кабель', count: 2 }]);

    await control('button-close').trigger('click');
    expect(detail.showSupplementModal).toBe(false);
    await wrapper.setProps({ show: false });
    detail.showSupplementModal = true;
    await wrapper.setProps({ show: true });
    await flushPromises();
  });

  afterEach(() => {
    wrapper?.unmount();
    sessionStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(['merged', 'pending'])('%s — обновляет карточку один раз, оставляет только новую позицию', async status => {
    await fill('Новый комментарий', 'Разъём');
    finish(ok({ supplement_id: 5, number: 1, status, counts: { items: 1 } }));
    await flushPromises();

    expect(wrapper.emitted('submitted')).toHaveLength(1);
    expect(detail.loadApplicationDetails).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.filter(([message]) => message.type === 'success')).toHaveLength(1);
    expect.soft(detail.showSupplementModal).toBe(true);
    expect(control('comment').element.value).toBe('Новый комментарий');
    expect(wrapper.vm.buildAdditions()).toEqual([{
      attachment_id: 14, items: [{ name: 'Разъём', count: 2, order_index: 1 }],
    }]);
    expect(detail.awaitingSupplement).toBe(status === 'pending');
    await wrapper.setProps({ waitingForApproval: detail.awaitingSupplement });
    await confirmAndClick();
    if (status === 'pending') {
      expect(posts).toHaveLength(1);
      expect(control('submit').element.disabled).toBe(true);
    } else {
      expect(posts).toHaveLength(2);
      expect(posts[1].comment).toBe('Новый комментарий');
      expect(posts[1].additions[0].items).toEqual([{ name: 'Разъём', count: 2, order_index: 1 }]);
      expect(posts[1].request_idempotency_key).not.toBe(posts[0].request_idempotency_key);
    }
  });

  it('не повторяет отправку при новом нажатии до ответа', async () => {
    await confirmAndClick();
    expect(posts).toHaveLength(1);
  });

  it('ждёт старый запрос и после повторного открытия всей карточки', async () => {
    wrapper.unmount();
    wrapper = openModal();
    await flushPromises();
    await fill('Другой текст', 'Новая строка');
    await confirmAndClick();
    expect.soft(posts).toHaveLength(1);
    finish(ok({ supplement_id: 5, number: 1, status: 'merged' }));
    await flushPromises();
    expect(detail.loadApplicationDetails).toHaveBeenCalledTimes(1);
    expect(detail.showSupplementModal).toBe(true);
    expect(control('comment').element.value).toBe('Другой текст');
    expect(wrapper.vm.currentRows.map(row => row.itemName)).toEqual(['Новая строка']);
    expect(Object.keys(sessionStorage).filter(k => k.startsWith('application-command:'))).toEqual([]);
  });

  it('изменённая позиция с прежним локальным номером остаётся в форме', async () => {
    const row = wrapper.vm.currentRows[0];
    wrapper.vm.updateRow({ ...row, itemName: 'Новый кабель' });
    finish(ok({ supplement_id: 5, number: 1, status: 'merged' }));
    await flushPromises();
    expect(wrapper.vm.currentRows.map(item => item.itemName)).toEqual(['Новый кабель']);
    expect(wrapper.vm.comment).toBe('');
    expect(detail.showSupplementModal).toBe(true);
  });

  it('другой сеанс не получает черновик и результат предыдущего', async () => {
    wrapper.unmount();
    useAuthStore().setTokens('test.' + btoa(JSON.stringify({ user_id: 8 })) + '.test');
    wrapper = openModal();
    await flushPromises();
    expect(wrapper.vm.comment).toBe('');
    expect(wrapper.vm.currentRows).toEqual([]);
    await fill('Новый ввод', 'Другая строка');
    finish(ok({ supplement_id: 5, number: 1, status: 'merged' }));
    await flushPromises();
    expect(wrapper.vm.comment).toBe('Новый ввод');
    expect(wrapper.vm.currentRows.map(row => row.itemName)).toEqual(['Другая строка']);
    expect(detail.loadApplicationDetails).not.toHaveBeenCalled();
    expect(wrapper.emitted('submitted')).toBeUndefined();
  });

  it('при сверке после обрыва отличает подтверждённое дополнение от нового ввода', async () => {
    finish(Response.json({ success: false, error: 'Ошибка сервера' }, { status: 500 }));
    await flushPromises();
    await fill('Новый комментарий', 'Разъём');
    statusResult = { state: 'committed', result: { supplement_id: 5, number: 1, status: 'merged' } };
    await confirmAndClick();
    expect(posts).toHaveLength(1);
    expect(detail.loadApplicationDetails).toHaveBeenCalledTimes(1);
    expect(detail.showSupplementModal).toBe(true);
    expect(wrapper.vm.currentRows.map(row => row.itemName)).toEqual(['Разъём']);
    expect(wrapper.vm.comment).toBe('Новый комментарий');
  });

  async function editAndConfirm(revision) {
    await control('comment').setValue('Новый комментарий');
    wrapper.vm.updateRow({ ...wrapper.vm.currentRows[0], itemName: 'Новый кабель' });
    await wrapper.vm.$nextTick();
    if (revision) {
      wrapper.getComponent(ApplicationConfirmation).vm.$emit('update:modelValue', revision);
      await wrapper.vm.$nextTick();
      expect(wrapper.vm.consentGiven).toEqual(revision);
    }
  }

  function expectEdits() {
    expect(detail.showSupplementModal).toBe(true);
    expect(control('comment').element.value).toBe('Новый комментарий');
    expect(wrapper.vm.currentRows.map(row => row.itemName)).toEqual(['Новый кабель']);
    expect(posts).toHaveLength(1);
  }

  it.each([
    ['merged', 'ответ'],
    ['pending', 'ответ'],
    ['merged', 'сверка'],
    ['pending', 'сверка'],
  ])('%s, %s — правка той же строки требует новой отметки после принятия', async (status, source) => {
    const result = { supplement_id: 5, number: 1, status };
    if (source === 'сверка') {
      finish(Response.json({ success: false, error: 'Ошибка сервера' }, { status: 500 }));
      await flushPromises();
      statusResult = { state: 'committed', result };
    }
    await editAndConfirm(posts[0].document_revision);
    if (source === 'сверка') await control('submit').trigger('click');
    else finish(ok(result));
    await flushPromises();
    await wrapper.setProps({ waitingForApproval: detail.awaitingSupplement });

    expectEdits();
    expect(detail.loadApplicationDetails).toHaveBeenCalledTimes(1);
    expect(detail.awaitingSupplement).toBe(status === 'pending');
    expect(wrapper.getComponent(ApplicationConfirmation).props('modelValue')).toBeNull();
    expect(control('submit').element.disabled).toBe(true);
    await confirmAndClick();
    if (status === 'pending') {
      expect(control('submit').element.disabled).toBe(true);
      expect(posts).toHaveLength(1);
    } else {
      expect(posts).toHaveLength(2);
      expect(posts[1].additions[0].items).toMatchObject([{ name: 'Новый кабель' }]);
      expect(posts[1].request_idempotency_key).not.toBe(posts[0].request_idempotency_key);
    }
  });

  it.each([
    { name: 'прежняя редакция', change: {}, refresh: true },
    { name: 'редакция ещё не отмечена', change: null, refresh: true },
    { name: 'карточка открыта заново', change: {}, refresh: true, remount: true },
    { name: 'другая публикация', change: { publication_id: 2 }, refresh: false },
    { name: 'другая версия', change: { version: 2 }, refresh: false },
    { name: 'другой хеш', change: { hash: 'next' }, refresh: false },
  ])('поздний 409 со сменой документа — $name', async ({ change, refresh, remount }) => {
    if (remount) {
      wrapper.unmount();
      wrapper = openModal();
      await flushPromises();
    }
    const original = posts[0].document_revision;
    const checked = change && { ...original, ...change };
    await editAndConfirm(checked);
    const previous = wrapper.getComponent(ApplicationConfirmation).element;
    finish(Response.json({ success: false, error: 'Смена редакции' }, {
      status: 409, headers: { 'X-Document-Revision-Changed': 'true' },
    }));
    await flushPromises();

    expectEdits();
    expect(wrapper.emitted('submitted')).toBeUndefined();
    const confirmation = wrapper.getComponent(ApplicationConfirmation);
    expect(confirmation.element !== previous).toBe(refresh);
    expect(notify.mock.calls.filter(([message]) => message.type === 'error')).toEqual([[{
      type: 'error',
      bold: refresh
        ? 'Подтвердите актуальную редакцию документа'
        : 'Дополнение не отправлено. Проверьте данные и отправьте ещё раз.',
    }]]);
    expect(confirmation.props('modelValue')).toEqual(refresh ? null : checked);
    expect(control('submit').element.disabled).toBe(refresh);
    const next = refresh ? { publication_id: 2, version: 2, hash: 'next' } : checked;
    if (refresh) {
      confirmation.vm.$emit('update:modelValue', next);
      await wrapper.vm.$nextTick();
    }
    await control('submit').trigger('click');
    await flushPromises();
    expect(posts).toHaveLength(2);
    expect(posts[1].document_revision).toEqual(next);
    expect(posts[1].request_idempotency_key).not.toBe(posts[0].request_idempotency_key);
  });

  it('обычный 409 не снимает отметку и не разрешает отправить правку без результата сверки', async () => {
    const revision = posts[0].document_revision;
    await editAndConfirm(revision);
    finish(Response.json({ success: false, error: 'Смена редакции' }, { status: 409 }));
    await flushPromises();
    expect(wrapper.getComponent(ApplicationConfirmation).props('modelValue')).toEqual(revision);
    await control('submit').trigger('click');
    await flushPromises();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/applications/operations/status'), expect.anything());
    expectEdits();
    expect(wrapper.emitted('submitted')).toBeUndefined();
  });

  it('отказ по прежнему дополнению не стирает новые данные', async () => {
    await fill('Новый комментарий', 'Разъём');
    finish(Response.json({ success: false, error: 'Ошибка проверки' }, { status: 400 }));
    await flushPromises();
    expect(detail.showSupplementModal).toBe(true);
    expect(detail.loadApplicationDetails).not.toHaveBeenCalled();
    expect(wrapper.emitted('submitted')).toBeUndefined();
    expect(control('comment').element.value).toBe('Новый комментарий');
    expect(wrapper.vm.currentRows).toContainEqual(expect.objectContaining({ itemName: 'Разъём', quantity: 2 }));
  });
});
