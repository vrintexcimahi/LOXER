/**
 * Sanitizes inline SVG markup before rendering via dangerouslySetInnerHTML
 * to prevent stored XSS (BUG-026).
 */
export function sanitizeSvgMarkup(rawSvg: string | null | undefined): string {
  if (!rawSvg || typeof rawSvg !== 'string') return '';
  const trimmed = rawSvg.trim();
  if (!/^<svg[\s>]/i.test(trimmed)) return '';

  const cleaned = trimmed
    // Remove dangerous container tags and their contents
    .replace(/<\s*(script|foreignObject|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    // Remove self-closing or unclosed dangerous tags
    .replace(/<\s*(script|foreignObject|iframe|object|embed|link|meta|base)\b[^>]*\/?>/gi, '')
    // Remove inline event handlers (onload, onerror, onclick, etc.)
    .replace(/\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    // Neutralize javascript:, vbscript:, and data:text/html URIs in href/xlink:href/src
    .replace(/\s+(xlink:href|href|src)\s*=\s*(?:"\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^"]*"|'\s*(?:javascript|vbscript|data\s*:\s*text\/html)[^']*')/gi, '');

  if (!/^<svg[\s>]/i.test(cleaned.trim())) return '';
  return cleaned;
}
