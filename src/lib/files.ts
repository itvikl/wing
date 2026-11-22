/**
 * Whether a stored media URL points at a PDF. Uploads keep the file's name
 * (and so its extension) at the end of the Storage path, URL-encoded before
 * the `?alt=media` query.
 */
export function isPdfUrl(url: string): boolean {
  if (!url) return false;
  try {
    return /\.pdf$/i.test(decodeURIComponent(new URL(url).pathname));
  } catch {
    return /\.pdf(\?|$)/i.test(url);
  }
}
