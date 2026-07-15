import sanitizeHtml from 'sanitize-html';

export function cleanText(value: string): string {
  return sanitizeHtml(value, { allowedTags: [], allowedAttributes: {} }).trim();
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}
