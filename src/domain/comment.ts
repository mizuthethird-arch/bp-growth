const HTML_TAGS = /<[^>]*>/g;
const HIDDEN_CHARACTERS = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;

/** The plain text of a customer comment: no HTML tags, control or bidi characters. Null when nothing is left. */
export function cleanComment(value: string | null | undefined): string | null {
  const text = (value ?? '').replace(HTML_TAGS, '').replace(/\s+/g, ' ').replace(HIDDEN_CHARACTERS, '').trim();
  return text === '' ? null : text;
}
