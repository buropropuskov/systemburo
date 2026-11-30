import { formatMomentDate } from '@/utils/datetime';

export function consentStateLabel(user) {
  if (user?.is_super_admin && user.username === 'buropropuskov') {
    return 'Не применяется к служебной учётной записи';
  }
  if (user?.consent_granted) {
    const when = formatMomentDate(user.consent_at);
    return when ? `Дано ${when}` : 'Дано';
  }
  return user?.consent_required ? 'Не дано' : 'Не дано (согласие сейчас не запрашивается)';
}
