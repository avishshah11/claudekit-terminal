// Token estimates without a tokenizer library: the same small estimator the ClaudeKit extension
// uses (src/lib/tokenizer.ts in the extension repo, which tests keep close to a GPT-style
// tokenizer). Claude's own tokenizer isn't public, so every count here is an estimate. Pure.

const SEGMENTS = new RegExp([
  '(\\p{Script=Han})',
  '([\\p{Script=Hiragana}\\p{Script=Katakana}])',
  '(\\p{Script=Hangul})',
  '([\\p{Script=Latin}_][\\p{Script=Latin}\\p{M}_]*)',
  '([\\p{Script=Cyrillic}\\p{Script=Greek}\\p{Script=Arabic}\\p{Script=Hebrew}\\p{Script=Armenian}\\p{Script=Georgian}][\\p{L}\\p{M}]*)',
  '(\\p{L}[\\p{L}\\p{M}]*)',
  '(\\p{N}+)',
  '(\\n[ \\t]*)',
  '([ \\t]+)',
  '(\\p{Extended_Pictographic})',
  '([^\\s\\p{L}\\p{N}\\p{M}]+)',
].join('|'), 'gu');

const HAN_TOKENS_PER_CHAR = 0.95;
const KANA_TOKENS_PER_CHAR = 1.1;
const HANGUL_TOKENS_PER_CHAR = 1.35;
const LATIN_CHARS_PER_TOKEN = 9;
const ALPHABET_CHARS_PER_TOKEN = 2.5;
const OTHER_SCRIPT_CHARS_PER_TOKEN = 0.8;
const DIGITS_PER_TOKEN = 3;
const SPACES_PER_TOKEN = 8;
const SYMBOLS_PER_TOKEN = 2.5;

export function estimateTokens(text) {
  if (!text) return 0;
  let tokens = 0;
  for (const match of String(text).matchAll(SEGMENTS)) {
    const [, han, kana, hangul, latin, alphabet, otherScript, digits, newline, spaces, emoji, symbols] = match;
    if (han) tokens += HAN_TOKENS_PER_CHAR;
    else if (kana) tokens += KANA_TOKENS_PER_CHAR;
    else if (hangul) tokens += HANGUL_TOKENS_PER_CHAR;
    else if (latin) tokens += Math.ceil(latin.length / LATIN_CHARS_PER_TOKEN);
    else if (alphabet) tokens += Math.ceil(alphabet.length / ALPHABET_CHARS_PER_TOKEN);
    else if (otherScript) tokens += Math.ceil(otherScript.length / OTHER_SCRIPT_CHARS_PER_TOKEN);
    else if (digits) tokens += Math.ceil(digits.length / DIGITS_PER_TOKEN);
    else if (newline) tokens += 1 + Math.floor((newline.length - 1) / SPACES_PER_TOKEN);
    else if (spaces) tokens += spaces.length > 1 ? Math.ceil(spaces.length / SPACES_PER_TOKEN) : 0;
    else if (emoji) tokens += 2;
    else if (symbols) tokens += Math.ceil(symbols.length / SYMBOLS_PER_TOKEN);
  }
  return Math.max(1, Math.round(tokens));
}

export function countWords(text) {
  const words = String(text ?? '').trim().match(/\S+/g);
  return words ? words.length : 0;
}
