const RUSSIAN_TEXT = /[а-яё]/iu;
const NETWORK_ERROR = /\b(?:failed to fetch|networkerror|network error|load failed|network request failed|err_network)\b/i;
const UNEXPECTED_RESPONSE = /(?:<\/?[a-z][\w:-]*(?:\s|\/?>)|<!doctype\b|(?:^|:\s*)[[{]\s*["{[\d\]}]|not valid json|unexpected token|unexpected end of (?:json|input)|invalid character .* (?:looking for|in literal))/i;
const INTERNAL_ERROR = /\b(?:syntaxerror|typeerror|referenceerror|rangeerror|internal server error|cannot read properties|bad gateway|gateway time-?out|service unavailable|sqlstate|panic:|http [45]\d\d|failed to (?:load|parse|decode))\b/i;
const HTTP_ERROR_TEXT = /(?:^|:\s*)(?:access denied|permission denied|unauthorized|forbidden|not found|bad request|method not allowed|too many requests)\b/i;

function isTechnical(value) {
  if (value == null) return false;
  if (typeof value !== 'string' && typeof value !== 'number') return true;
  return NETWORK_ERROR.test(value) || UNEXPECTED_RESPONSE.test(value)
    || INTERNAL_ERROR.test(value) || HTTP_ERROR_TEXT.test(value);
}

export function normalizeToastErrorText({ prefix, bold, suffix, title }) {
  const safeTitle = title && (isTechnical(title) || !RUSSIAN_TEXT.test(title)) ? undefined : title;
  const parts = [prefix, bold, suffix];
  const message = parts.filter(part => typeof part === 'string' || typeof part === 'number').join('');
  if (!parts.some(isTechnical) && !isTechnical(message) && RUSSIAN_TEXT.test(message)) {
    return { prefix, bold, suffix, title: safeTitle };
  }

  // Сохраняем название сбойного действия, если компонент передал его отдельной подписью.
  const context = typeof prefix === 'string' && /[:—-]\s*$/.test(prefix)
    && RUSSIAN_TEXT.test(prefix) && !isTechnical(prefix)
    ? prefix.replace(/\s*[:—-]\s*$/, '. ')
    : '';
  let detail = 'Повторите попытку позже.';
  if (NETWORK_ERROR.test(message)) {
    detail = 'Проверьте подключение к интернету.';
  } else if (UNEXPECTED_RESPONSE.test(message)) {
    detail = 'Обновите страницу и проверьте результат.';
  }
  return { prefix: context || 'Не удалось выполнить действие. ', bold: detail, suffix: '', title: safeTitle };
}
