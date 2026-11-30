import { describe, expect, it } from 'vitest';
import { formatDataProcessingHtml } from '../dataProcessingFormat';
import { sanitizeHtml } from '../sanitize';

function render(html) {
  return new DOMParser().parseFromString(formatDataProcessingHtml(html), 'text/html').body;
}
const flat = 'ПОЛИТИКА КОНФИДЕНЦИАЛЬНОСТИ г. Москва, 30 ноября 2026 г. Документ действует с даты публикации. 1. ОБЩИЕ ПОЛОЖЕНИЯ 1.1. Настоящий порядок действует с 30.11.2026. 1.2. См. ст. 22. Далее применяются общие правила. 2. ПОРЯДОК ОБРАБОТКИ 2.1. Срок определяется в заявке.';

describe('formatDataProcessingHtml', () => {
  it.each([flat, '<p>' + flat + '</p>'])('разделяет последовательные пункты с сохранением текста и нумерации', html => {
    const body = render(html);
    expect([...body.querySelectorAll('h2')].map(node => node.textContent)).toEqual([
      'ПОЛИТИКА КОНФИДЕНЦИАЛЬНОСТИ', '1. ОБЩИЕ ПОЛОЖЕНИЯ', '2. ПОРЯДОК ОБРАБОТКИ',
    ]);
    expect([...body.children].map(node => node.textContent).join(' ')).toBe(flat);
    expect(body.querySelectorAll('p')).toHaveLength(4);
  });

  it('не разбивает ссылки на статьи и даты как пункты', () => {
    const text = 'Настоящий порядок действует с 30.11.2026. См. ст. 22. Далее применяются общие правила.';
    expect(render(text).children).toHaveLength(1);
    expect(render(text).textContent).toBe(text);
  });

  it('сохраняет авторские списки, ссылки и выделения', () => {
    const rich = '<h2>Порядок</h2><p>Уведомление <strong>до подачи</strong>.</p><ol start="4"><li><a href="/policy">Текст</a></li></ol>';
    expect(render(rich).innerHTML).toBe(sanitizeHtml(rich));
  });

  it('показывает явные переносы и сохраняет буквальные угловые скобки как текст', () => {
    const body = render('<p>ОБЩИЕ ПОЛОЖЕНИЯ<br>Символы &lt;раздел&gt; отображаются в тексте.</p>');
    expect(body.querySelector('h2').textContent).toBe('ОБЩИЕ ПОЛОЖЕНИЯ');
    expect(body.querySelector('p').textContent).toBe('Символы <раздел> отображаются в тексте.');
    expect(body.querySelector('раздел')).toBeNull();
  });

  it('удаляет запрещённую разметку до форматирования', () => {
    expect(render('<p>Порядок</p><form>Ввод</form>').innerHTML).toBe('<p>Порядок</p>Ввод');
  });
});
