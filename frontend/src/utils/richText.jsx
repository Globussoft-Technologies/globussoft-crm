const ALLOWED_TAGS = new Set([
  'A', 'B', 'BLOCKQUOTE', 'BR', 'DEL', 'DIV', 'EM', 'FONT', 'I', 'IMG',
  'LI', 'OL', 'P', 'S', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'U', 'UL',
]);
const DROP_CONTENT_TAGS = new Set(['IFRAME', 'OBJECT', 'SCRIPT', 'STYLE', 'TEMPLATE']);
const ALLOWED_STYLE_PROPERTIES = new Set(['font-style', 'font-weight', 'text-align', 'text-decoration']);
const FORMATTING_TAG_PATTERN = /<\/?(?:a|b|blockquote|br|del|div|em|font|i|img|li|ol|p|s|span|strike|strong|sub|sup|u|ul)(?:\s[^>]*)?>/i;
const ESCAPED_FORMATTING_TAG_PATTERN = /&lt;\/?(?:a|b|blockquote|br|del|div|em|font|i|img|li|ol|p|s|span|strike|strong|sub|sup|u|ul)(?:\s[^>]*)?&gt;/i;

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function plainTextHtml(value) {
  return escapeHtml(value).replace(/\r\n?|\n/g, '<br>');
}

function safeUrl(value, { allowMailto = false } = {}) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  if (/^data:image\/(?:gif|jpe?g|png|webp|bmp);base64,[a-z0-9+/=\s]+$/i.test(raw)) return raw;
  try {
    const parsed = new URL(raw, window.location.origin);
    const allowed = ['http:', 'https:'];
    if (allowMailto) allowed.push('mailto:');
    if (!allowed.includes(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

const EMAIL_TAGS = new Set(['TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'HR', 'CENTER']);
const EMAIL_TAG_PATTERN = /(?:<|&lt;)\/?(?:table|tr|td|th|h[1-4]|center|hr)(?:\s|>|&gt;)/i;
const EMAIL_LENGTH = /^(?:0|\d{1,4}(?:\.\d+)?(?:px|em|rem|%))$/i;

function allowedEmailStyle(property, value) {
  if (/^(?:width|max-width|font-size|padding(?:-(?:left|right|top|bottom))?|margin(?:-(?:left|right|top|bottom))?)$/.test(property)) {
    const sizes = value.split(/\s+/);
    return sizes.length <= 4 && sizes.every(v => EMAIL_LENGTH.test(v) || (property.startsWith('margin') && v === 'auto'));
  }
  if (property === 'line-height') return EMAIL_LENGTH.test(value) || /^\d(?:\.\d+)?$/.test(value);
  if (property === 'color' || property === 'background-color') return /^(?:#[a-f0-9]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i.test(value);
  if (property === 'font-family') return /^[a-z0-9 ,"'-]+$/i.test(value);
  if (property === 'border-collapse') return value === 'collapse' || value === 'separate';
  return false;
}

function safeStyle(value, tag, emailLayout) {
  const declarations = [];
  for (const declaration of String(value || '').split(';')) {
    const separator = declaration.indexOf(':');
    if (separator < 0) continue;
    const property = declaration.slice(0, separator).trim().toLowerCase();
    const styleValue = declaration.slice(separator + 1).trim().toLowerCase();
    if (emailLayout && tag === 'IMG' && property === 'display' && styleValue === 'block') {
      declarations.push('display: block');
      continue;
    }
    if (tag === 'IMG' && ['width', 'height', 'max-width', 'max-height'].includes(property)) {
      if (/^(?:\d{1,4}(?:\.\d{1,2})?px|100%)$/.test(styleValue)) {
        declarations.push(`${property}: ${styleValue}`);
      }
      continue;
    }
    if (emailLayout && allowedEmailStyle(property, styleValue)) {
      declarations.push(`${property}: ${styleValue}`);
      continue;
    }
    if (!ALLOWED_STYLE_PROPERTIES.has(property)) continue;
    const allowedValue = property === 'text-align'
      ? ['left', 'center', 'right', 'justify'].includes(styleValue)
      : property === 'font-weight'
        ? ['normal', 'bold', '400', '500', '600', '700'].includes(styleValue)
        : property === 'font-style'
          ? ['normal', 'italic'].includes(styleValue)
          : ['none', 'underline', 'line-through'].includes(styleValue);
    if (allowedValue) declarations.push(`${property}: ${styleValue}`);
  }
  return declarations.join('; ');
}

function copySafeNodes(source, target, emailLayout) {
  for (const node of Array.from(source.childNodes || [])) {
    if (node.nodeType === Node.TEXT_NODE) {
      target.appendChild(document.createTextNode(node.nodeValue || ''));
      continue;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const tag = node.tagName.toUpperCase();
    if (DROP_CONTENT_TAGS.has(tag)) continue;
    if (!ALLOWED_TAGS.has(tag) && !(emailLayout && EMAIL_TAGS.has(tag))) {
      copySafeNodes(node, target, emailLayout);
      continue;
    }

    const element = document.createElement(tag.toLowerCase());
    if (tag === 'A') {
      const href = safeUrl(node.getAttribute('href'), { allowMailto: true });
      if (href) element.setAttribute('href', href);
      const title = node.getAttribute('title');
      if (title) element.setAttribute('title', title);
      if (node.getAttribute('target') === '_blank') {
        element.setAttribute('target', '_blank');
        element.setAttribute('rel', 'noopener noreferrer');
      }
    } else if (tag === 'IMG') {
      const src = safeUrl(node.getAttribute('src'));
      if (!src) continue;
      element.setAttribute('src', src);
      const alt = node.getAttribute('alt');
      if (alt) element.setAttribute('alt', alt);
    } else if (tag === 'FONT') {
      const size = node.getAttribute('size');
      if (/^[1-7]$/.test(size || '')) element.setAttribute('size', size);
    }
    if (emailLayout) {
      const align = node.getAttribute('align');
      if (/^(left|right|center)$/i.test(align || '')) element.setAttribute('align', align);
      for (const key of ['width', 'cellpadding', 'cellspacing', 'colspan', 'rowspan']) {
        const attribute = node.getAttribute(key);
        if (/^\d{1,4}%?$/.test(attribute || '')) element.setAttribute(key, attribute);
      }
    }
    const style = safeStyle(node.getAttribute('style'), tag, emailLayout);
    if (style) element.setAttribute('style', style);
    copySafeNodes(node, element, emailLayout);
    target.appendChild(element);
  }
}

function sanitizeHtmlSource(value, emailLayout = false) {
  const input = String(value ?? '');
  if (!input) return '';
  if (typeof DOMParser === 'undefined' || typeof document === 'undefined') return plainTextHtml(input);

  let html = input;
  const escaped = emailLayout
    ? !input.includes('<') && isRichTextMarkup(input, true)
    : ESCAPED_FORMATTING_TAG_PATTERN.test(input);
  if (escaped) {
    const decoded = new DOMParser().parseFromString(input, 'text/html').body.textContent || '';
    if (FORMATTING_TAG_PATTERN.test(decoded) || (emailLayout && EMAIL_TAG_PATTERN.test(decoded))) html = decoded;
  }
  const parsed = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  const source = parsed.body.firstElementChild;
  const output = document.createElement('div');
  if (source) copySafeNodes(source, output, emailLayout);
  return output.innerHTML;
}

export function sanitizeRichTextHtml(value) {
  const input = String(value ?? '');
  if (!input) return '';
  if (typeof DOMParser === 'undefined' || typeof document === 'undefined') return plainTextHtml(input);

  let html = input;
  if (ESCAPED_FORMATTING_TAG_PATTERN.test(input)) {
    const decoded = new DOMParser().parseFromString(input, 'text/html').body.textContent || '';
    if (FORMATTING_TAG_PATTERN.test(decoded)) html = decoded;
  }
  if (!FORMATTING_TAG_PATTERN.test(html)) return plainTextHtml(html);

  return sanitizeHtmlSource(html);
}

// Generic CRM note editors provide `innerHTML`, even when a note contains only
// text. Treating that value as plain text escapes existing entities a second
// time (`&amp;` -> `&amp;amp;`). Collapse only known double-encoded entities from
// legacy notes, then sanitize the value as HTML source.
export function sanitizeGenericRichTextHtml(value) {
  let input = String(value ?? '');
  for (let pass = 0; pass < 3; pass += 1) {
    const normalized = input.replace(
      /&amp;(?=(?:amp|lt|gt|quot|apos|#39|#x27);)/gi,
      '&',
    );
    if (normalized === input) break;
    input = normalized;
  }
  return sanitizeHtmlSource(input);
}

export function encodeRichTextHtml(value) {
  const bytes = new TextEncoder().encode(String(value ?? ''));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function isRichTextMarkup(value, emailLayout = false) {
  const input = String(value ?? '');
  return FORMATTING_TAG_PATTERN.test(input) || ESCAPED_FORMATTING_TAG_PATTERN.test(input) || (emailLayout && EMAIL_TAG_PATTERN.test(input));
}

export function richTextToPlainText(value) {
  const input = String(value ?? '');
  if (!input) return '';
  if (typeof DOMParser === 'undefined') return input;
  const decoded = ESCAPED_FORMATTING_TAG_PATTERN.test(input)
    ? (new DOMParser().parseFromString(input, 'text/html').body.textContent || '')
    : input;
  const parsed = new DOMParser().parseFromString(decoded, 'text/html');
  return (parsed.body.textContent || decoded).replace(/\u00a0/g, ' ');
}

function visibleTextWithBreaks(node) {
  let text = '';
  for (const child of Array.from(node.childNodes || [])) {
    if (child.nodeType === Node.TEXT_NODE) {
      text += child.nodeValue || '';
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      text += child.tagName.toUpperCase() === 'BR' ? '\n' : visibleTextWithBreaks(child);
    }
  }
  return text;
}

function removeFollowingContent(node, root) {
  let current = node;
  while (current && current !== root) {
    let sibling = current.nextSibling;
    while (sibling) {
      const next = sibling.nextSibling;
      sibling.remove();
      sibling = next;
    }
    current = current.parentNode;
  }
}

export function truncateRichTextHtml(value, maxWords = 50, { genericHtml = false } = {}) {
  const html = genericHtml
    ? sanitizeGenericRichTextHtml(value)
    : sanitizeRichTextHtml(value);
  const limit = Math.max(0, Number(maxWords) || 0);
  if (!html) return { html: '', wordCount: 0, truncated: false };
  if (typeof document === 'undefined') {
    const words = String(value ?? '').trim().split(/\s+/).filter(Boolean);
    return { html, wordCount: words.length, truncated: words.length > limit };
  }

  const source = document.createElement('div');
  source.innerHTML = html;
  const wordCount = visibleTextWithBreaks(source).trim().split(/\s+/).filter(Boolean).length;
  if (wordCount <= limit) return { html, wordCount, truncated: false };

  const walker = document.createTreeWalker(source, 4);
  const textNodes = [];
  let node = walker.nextNode();
  while (node) {
    textNodes.push(node);
    node = walker.nextNode();
  }

  let remaining = limit;
  for (const textNode of textNodes) {
    const text = textNode.nodeValue || '';
    const matches = [...text.matchAll(/\S+/g)];
    if (matches.length <= remaining) {
      remaining -= matches.length;
      continue;
    }
    if (remaining === 0) {
      textNode.nodeValue = '…';
    } else {
      const lastWord = matches[remaining - 1];
      textNode.nodeValue = `${text.slice(0, lastWord.index + lastWord[0].length)}…`;
    }
    removeFollowingContent(textNode, source);
    break;
  }
  return { html: source.innerHTML, wordCount, truncated: true };
}

export function RichText({ value, as: Element = 'div', className, style, genericHtml = false, emailLayout = false }) {
  const safeHtml = genericHtml
    ? sanitizeGenericRichTextHtml(value)
    : emailLayout ? sanitizeHtmlSource(value, true) : sanitizeRichTextHtml(value);
  return <Element className={className} style={style} dangerouslySetInnerHTML={{ __html: safeHtml }} />;
}
