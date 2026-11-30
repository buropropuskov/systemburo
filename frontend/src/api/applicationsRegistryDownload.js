import { parseContentDispositionFilename } from '@/utils/download';
import { apiRequest } from './client';

export async function downloadRegistryFile(params) {
  const query = new URLSearchParams(params).toString();
  const res = await apiRequest(`/applications/export${query ? '?' + query : ''}`);
  if (!res.ok) throw new Error(`Не удалось выгрузить реестр: ${res.status}`);

  const filename = parseContentDispositionFilename(res.headers.get('Content-Disposition'), 'Реестр заявок.xlsx');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
