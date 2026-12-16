/** Leaflet tooltips accept strings as HTML. Build a text-only element so names are never parsed as markup. */
export function createTextElement<T extends { textContent: string | null }>(
  documentLike: { createElement(tag: 'span'): T },
  text: string,
): T {
  const element = documentLike.createElement('span');
  element.textContent = text;
  return element;
}
