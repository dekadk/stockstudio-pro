/**
 * FilenameParser.js — Smart Microstock Filename Context & Keyword Extractor
 *
 * Extracts meaningful human-authored subject, motif, cultural, and style words from
 * raw asset filenames while stripping extensions, dates, sequence numbers, camera codes,
 * UUID/hex hashes, resolution tags, generator noise, and prohibited microstock terms.
 */

const MEDIA_EXTENSIONS_RE = /\.(svgz?|epsf?|ai|pdf|cdr|jpe?g|png|webp|tiff?|gif|bmp|avif|heic|raw|cr2|nef|arw|dng|psd|mp4|mov|avi|mkv|webm|m4v|wmv|flv|mpeg|mpg|3gp|zip|rar|7z)$/i;

/**
 * Stems that represent pure camera counters, OS screenshots, generic placeholders,
 * or machine-generated filenames with zero descriptive value.
 */
const GENERIC_CAMERA_OR_PLACEHOLDER_STEM_RE = /^(?:img|dsc|dscf|dscn|dji|dcim|pxl|mov|vid|mvi|gopr|gh\d*|mah\d*|sam|pic|photo|image|video|clip|footage|vector|illustration|vector[\s_-]*optimized|optimized|auto[\s_-]*traced?|traced|before|after|file|asset|untitled|unnamed|screenshot|screen[\s_-]?shot|capture|render|output|export|draft|final|new[\s_-]?project|artwork|design|layer|group|frame|slide|page|item|document|scan|default|placeholder|thumb|thumbnail|preview|sample|test|whatsapp[\s_-]?(?:image|video)|telegram[\s_-]?(?:image|video)|chatgpt[\s_-]?image|gemini[\s_-]?generated[\s_-]?image)(?:[\s_.-]*(?:\d+|copy|final|edit|edited|v\d+|at|am|pm))*$/i;

const UUID_OR_HEX_STEM_RE = /^(?:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|[0-9a-f]{10,}|[0-9_-]+)$/i;

/**
 * Technical, workflow, dimension, AI-tool, and agency noise tokens to strip.
 */
const NOISE_TOKENS = new Set([
  'copy', 'final', 'draft', 'edit', 'edited', 'upscale', 'upscaled', 'denoise', 'denoised',
  'optimize', 'optimized', 'optimizer', 'traced', 'autotrace', 'autotraced', 'vectorizer',
  'raw', 'rgb', 'cmyk', 'srgb', 'eps', 'eps8', 'eps10', 'svg', 'ai', 'pdf', 'cdr',
  'jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff', 'gif', 'bmp', 'mp4', 'mov', 'avi', 'mkv', 'webm',
  'vector', 'vectors', 'photo', 'photos', 'image', 'images', 'video', 'videos', 'footage',
  'clipart', 'illustration', 'illustrations',
  '4k', '8k', '2k', '6k', 'hd', 'fhd', 'uhd', 'qhd', 'sd', 'fps', 'dpi', 'ppi', 'px', 'pt', 'mm', 'cm',
  'midjourney', 'mj', 'dalle', 'firefly', 'flux', 'ideogram', 'leonardo', 'seedream', 'magnific',
  'stable', 'diffusion', 'sdxl', 'niji', 'pikaso', 'mystic', 'imagen', 'runway',
  'stockstudio', 'flowpilot', 'shutterstock', 'adobestock', 'freepik', 'vecteezy',
  'dreamstime', 'depositphotos', 'miricanvas', 'yayimages', 'alamy', 'istock', 'getty',
  'transparent', 'isolated', 'nobg', 'rembg', 'bg', 'copyspace',
  'ver', 'rev', 'version', 'temp', 'tmp', 'test', 'sample', 'preview', 'thumb', 'thumbnail',
  'untitled', 'asset', 'file', 'upload', 'item', 'part',
  // Prohibited general/trademark terms
  'best', 'top', 'trademark', 'brand',
  'apple', 'iphone', 'ipad', 'nike', 'adidas', 'disney', 'lego', 'pepsi', 'google', 'microsoft'
]);

/**
 * Grammatical filler stopwords excluded from standalone single-word keyword slots
 * (kept out of keyword chips so priority slots go to real searchable concepts).
 */
const KEYWORD_STOPWORDS = new Set([
  'the', 'and', 'with', 'for', 'from', 'into', 'onto', 'over', 'under', 'about',
  'this', 'that', 'these', 'those', 'your', 'our', 'their', 'his', 'her', 'its',
  'are', 'was', 'were', 'been', 'being', 'have', 'has', 'had', 'not', 'but', 'nor',
  'yet', 'via', 'per', 'than', 'then'
]);

/**
 * Permitted short alphanumeric tokens that have real commercial microstock meaning.
 */
const ALLOWED_ALPHANUMERIC_TOKENS = new Set(['2d', '3d']);

/**
 * Checks whether a lowercase token is a technical/numeric/hash noise token.
 * @param {string} token
 * @returns {boolean}
 */
function isNoiseToken(token) {
  if (!token || token.length < 2) return true;
  if (ALLOWED_ALPHANUMERIC_TOKENS.has(token)) return false;

  // Pure numbers or numeric ranges
  if (/^\d+$/.test(token)) return true;

  // Version / sequence / aspect / Midjourney upscale markers (v1, ver2, rev3, p01, id123, u1..u4, ar16)
  if (/^(?:v|ver|rev|p|pg|id|no|num|seq|part|ch|ep|u|s|q|ar|seed)\d+[a-z]?$/i.test(token)) return true;

  // Dimensions & resolutions (1920x1080, 300dpi, 2100pt, 60fps, 1080p, 720p)
  if (/^\d+x\d+$/.test(token)) return true;
  if (/^\d+(?:px|pt|mm|cm|in|dpi|ppi|fps|mp|hz|kbps|mbps|bit|p|k)$/i.test(token)) return true;

  // Hex / UUID / hash fragments containing digits (e.g. "a3f98c12", "4b10", "01a")
  if (/\d/.test(token)) return true;

  if (NOISE_TOKENS.has(token)) return true;

  return false;
}

/**
 * Parses a raw asset filename or label into clean meaningful context for AI prompt
 * guidance and high-priority microstock keywords.
 *
 * @param {string} rawFilename - Raw filename, path, or card title label
 * @returns {{ cleanPhrase: string, keywords: string[], rawStem: string }}
 */
export function parseFilenameContext(rawFilename) {
  if (!rawFilename || typeof rawFilename !== 'string') {
    return { cleanPhrase: '', keywords: [], rawStem: '' };
  }

  let str = rawFilename.trim();
  if (!str) {
    return { cleanPhrase: '', keywords: [], rawStem: '' };
  }

  // Strip query string and hash fragment if URL-like
  str = str.replace(/[?#].*$/, '').trim();

  // Extract basename if directory slashes are present
  const parts = str.split(/[\\/]/).filter(Boolean);
  if (parts.length > 0) {
    str = parts[parts.length - 1];
  }

  // Decode percent-encoded characters safely
  if (str.includes('%')) {
    try {
      str = decodeURIComponent(str);
    } catch {
      // Keep original if malformed URI sequence
    }
  }

  // Strip chained media extensions (e.g. ".eps.svg", ".jpg")
  let stem = str.trim();
  while (MEDIA_EXTENSIONS_RE.test(stem)) {
    stem = stem.replace(MEDIA_EXTENSIONS_RE, '').trim();
  }

  if (!stem) {
    return { cleanPhrase: '', keywords: [], rawStem: '' };
  }

  // Reject pure camera counters, generic placeholders, UUIDs, or hex hashes upfront
  if (GENERIC_CAMERA_OR_PLACEHOLDER_STEM_RE.test(stem) || UUID_OR_HEX_STEM_RE.test(stem)) {
    return { cleanPhrase: '', keywords: [], rawStem: stem };
  }

  // Split camelCase boundaries (e.g. "parangDiagonal" -> "parang Diagonal")
  const decamelized = stem
    .replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
    .replace(/([\p{Lu}]+)([\p{Lu}][\p{Ll}])/gu, '$1 $2');

  // Split on common filename delimiters and strip remaining non-letter/number chars
  const rawTokens = decamelized
    .split(/[\s_.\-+()[\]{},;:/\\|'"`~!@#$%^&*=<>?]+/u)
    .map(tok => tok.replace(/[^\p{L}\p{N}]/gu, '').toLowerCase().trim())
    .filter(Boolean);

  const phraseWords = [];
  const keywordCandidates = [];
  const seenKeywords = new Set();
  let substantiveWordCount = 0;

  for (const tok of rawTokens) {
    if (isNoiseToken(tok)) continue;

    // Multi-word banned phrase guard (e.g., coca + cola handled if adjacent later)
    if (phraseWords.length > 0) {
      const prev = phraseWords[phraseWords.length - 1];
      if ((prev === 'coca' && tok === 'cola') || (prev === 'white' && tok === 'background') || (prev === 'no' && tok === 'people') || (prev === 'copy' && tok === 'space') || (prev === 'high' && tok === 'quality')) {
        phraseWords.pop();
        if (keywordCandidates[keywordCandidates.length - 1] === prev) {
          keywordCandidates.pop();
          seenKeywords.delete(prev);
          if (prev.length >= 3 && !KEYWORD_STOPWORDS.has(prev)) {
            substantiveWordCount = Math.max(0, substantiveWordCount - 1);
          }
        }
        continue;
      }
    }

    phraseWords.push(tok);

    if (KEYWORD_STOPWORDS.has(tok)) {
      continue;
    }

    // Require length >= 3 for normal words (or allowed 2-char tokens like '3d'/'2d' or non-Latin scripts >= 2)
    const isNonLatin = /[^\u0000-\u007f]/.test(tok);
    const isSubstantive = tok.length >= 3 || ALLOWED_ALPHANUMERIC_TOKENS.has(tok) || (isNonLatin && tok.length >= 2);
    if (!isSubstantive) continue;

    substantiveWordCount++;
    if (!seenKeywords.has(tok)) {
      seenKeywords.add(tok);
      keywordCandidates.push(tok);
    }
  }

  if (substantiveWordCount === 0 || keywordCandidates.length === 0) {
    return { cleanPhrase: '', keywords: [], rawStem: stem };
  }

  // Cap filename priority keywords to at most 10 distinct words so AI still fills rich conceptual variety
  const keywords = keywordCandidates.slice(0, 10);
  const cleanPhrase = phraseWords.slice(0, 16).join(' ');

  return {
    cleanPhrase,
    keywords,
    rawStem: stem
  };
}
