/** Формат, для которого извлечения нет (например легаси .doc). */
export class UnsupportedDocumentError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnsupportedDocumentError';
  }
}

export const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// В DOCX хранятся XML с пространствами имён, их нельзя пропускать через
// очиститель HTML. Политика остаётся закрытой, наружу отдаём только XML DOM.
const wordXml = globalThis.trustedTypes?.createPolicy('word-xml', {
  createHTML(value) {
    if (!value.includes(WORD_NS) || /<!DOCTYPE|<!ENTITY/i.test(value)) {
      throw new UnsupportedDocumentError('Неверный формат XML в документе Word.');
    }
    return value;
  },
});

export function parseWordXml(xml, root) {
  const doc = new DOMParser().parseFromString(wordXml ? wordXml.createHTML(xml) : xml, 'application/xml');
  if (doc.documentElement.namespaceURI !== WORD_NS || doc.documentElement.localName !== root) {
    throw new UnsupportedDocumentError('Не удалось разобрать содержимое DOCX.');
  }
  return doc;
}
