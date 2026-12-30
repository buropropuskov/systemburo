import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { shallowMount } from '@vue/test-utils';
import ActionBar from '@/components/ApplicationDetail/ApplicationActionBar.vue';
import { apiRequest } from '@/api/client';
import { interceptRead, setReadInterceptor } from '@/api/readInterceptor';
import { createCenterDemoResponder, DEMO_ACTION_MESSAGE } from '../centerDemoResponder';
import { buildDemoCenterScenario } from '../demoCenterScenarios';
vi.mock('@/api/client', () => ({ apiRequest: vi.fn() }));
const build=scene=>buildDemoCenterScenario({scene,actorId:42,now:Date.parse('2026-10-28T12:00:00Z')});
beforeEach(()=>{setActivePinia(createPinia());vi.clearAllMocks();});
function mount(scene,{acceptor=false,allow=true}={}){const data=build(scene);return shallowMount(ActionBar,{props:{application:data.application,responsibleUsers:data.responsibleUsers,currentUserId:42,isApprover:acceptor,approvalAllowed:allow,supplements:data.supplements,hasUnoverriddenBlacklistFlags:data.application.has_unoverridden_blacklist_flags},global:{stubs:{BaseModal:true,Badge:true}}});}
describe('actual action bar with role-scoped scenes',()=>{
  it('reviewer sees own vote; explicit denial removes it, membership remains real',async()=>{
    const wrapper=mount('reviewer-pending');expect(wrapper.vm.isResponsibleUser).toBe(true);expect(wrapper.vm.showsApproveButton).toBe(true);
    expect(wrapper.vm.isApproverUser).toBe(false);await wrapper.setProps({approvalAllowed:false});expect(wrapper.vm.showsApproveButton).toBe(false);wrapper.unmount();
  });
  it('acceptor and combined roles retain distinct scene actions',()=>{
    const accept=mount('accept-ready',{acceptor:true});expect(accept.vm.isResponsibleUser).toBe(false);expect(accept.vm.canTakeToWork).toBe(true);expect(accept.text()).toContain('Принять');accept.unmount();
    const both=mount('reviewer-pending',{acceptor:true});expect(both.vm.showsApproveButton).toBe(true);expect(both.vm.approvingCompletesConfirmation).toBe(false);expect(both.vm.canTakeToWork).toBe(false);both.unmount();
    const supplement=mount('accept-supplement-approved',{acceptor:true});expect(supplement.vm.canDecideSupplement).toBe(true);expect(supplement.text()).toContain('Принять доп. №1');supplement.unmount();
  });
  it.each(['acceptApplication','rejectApplication'])('%s reports controlled local rejection without raw envelope or false success',async method=>{
    const data=build('accept-ready'),respond=createCenterDemoResponder(data);
    apiRequest.mockImplementation((path,options)=>Promise.resolve(respond(path,options.method)));
    const wrapper=mount('accept-ready',{acceptor:true});await wrapper.vm[method]();
    const event=wrapper.emitted('action-completed').at(-1)[0];expect(event.success).toBe(false);expect(event.message).toContain(DEMO_ACTION_MESSAGE);expect(event.message).not.toContain('success');wrapper.unmount();
  });
  it('reviewer refusal stays a human error and never records a successful vote',async()=>{
    apiRequest.mockResolvedValue(new Response(JSON.stringify({success:false,error:DEMO_ACTION_MESSAGE}),{status:409}));
    const wrapper=mount('reviewer-pending');await wrapper.vm.updateConfirmation('Согласовано');
    expect(wrapper.emitted('action-completed').at(-1)[0]).toMatchObject({success:false,message:expect.stringContaining(DEMO_ACTION_MESSAGE)});wrapper.unmount();
  });
  it('combined-role rejection of its vote never proceeds to a take-to-work write',async()=>{
    const data=build('reviewer-pending'),respond=createCenterDemoResponder(data);
    apiRequest.mockImplementation((path,options)=>Promise.resolve(respond(path,options.method)));
    const wrapper=mount('reviewer-pending',{acceptor:true});await wrapper.vm.handleCombinedAction('accept');
    expect(apiRequest).toHaveBeenCalledOnce();expect(apiRequest.mock.calls[0][0]).toMatch(/\/approve$/);
    const event=wrapper.emitted('action-completed').at(-1)[0];expect(event.success).toBe(false);expect(event.message).toContain(DEMO_ACTION_MESSAGE);expect(event.message).not.toContain('success');wrapper.unmount();
  });
  it('preserves a real human error through the same parser',async()=>{
    apiRequest.mockResolvedValue(new Response('Заявка уже принята другим сотрудником',{status:409}));
    const wrapper=mount('accept-ready',{acceptor:true});await wrapper.vm.acceptApplication();expect(wrapper.emitted('action-completed').at(-1)[0].message).toContain('Заявка уже принята другим сотрудником');wrapper.unmount();
  });
});

describe('Учебный фильтр типов вложений Центра', () => {
  it.each(['accept-ready', 'reviewer-pending'])('возвращает только типы сценария %s до конца показа', async scene => {
    const snapshot = build(scene);
    const [cars, people] = snapshot.attachments;
    snapshot.attachments.push({ ...cars, id: 999000104, attachment_name: 'another_card' });
    const path = '/applications/attachment-types';
    setReadInterceptor(createCenterDemoResponder(snapshot));
    try {
      for (const archive of ['false', 'true']) {
        const response = interceptRead(path + '?archive=' + archive, { method: 'GET' });
        expect(await response.json()).toEqual({
          success: true,
          data: [
            { id: cars.unique_attachment_id, display_name: 'Автозаявка', name: null, title: 'АВТОЗАЯВКИ', is_active: true },
            { id: people.unique_attachment_id, display_name: 'Заявка на работы', name: null, title: 'ЗАЯВКИ НА РАБОТЫ', is_active: true },
          ],
        });
      }
      expect(interceptRead(path, { method: 'POST' })).toBeNull();
      expect(interceptRead(path + '/other')).toBeNull();
      expect(interceptRead('/attachments')).toBeNull();
    } finally {
      setReadInterceptor(null);
    }
    expect(interceptRead(path + '?archive=false')).toBeNull();
  });
});
