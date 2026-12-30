const MODEL = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const OCR_MODEL = process.env.OPENAI_OCR_MODEL || MODEL;
const MAX_CHUNK_LENGTH = 300;
const SENTENCE_END = new Set(Array.from('。！？!?；;\n'));
const CLOSING_PUNCTUATION = new Set(Array.from('”’」』】）》)]}'));
const HAN = /\p{Script=Han}/u;

function chunks(text, max = MAX_CHUNK_LENGTH) {
  const chars = Array.from(text);
  const sentences = [];
  let start = 0;

  for (let i = 0; i < chars.length; i++) {
    if (!SENTENCE_END.has(chars[i])) continue;
    while (i + 1 < chars.length && (SENTENCE_END.has(chars[i + 1]) || CLOSING_PUNCTUATION.has(chars[i + 1]))) i++;
    sentences.push(chars.slice(start, i + 1).join(''));
    start = i + 1;
  }
  if (start < chars.length) sentences.push(chars.slice(start).join(''));

  const out = [];
  let current = '';
  for (const sentence of sentences) {
    const part = Array.from(sentence);
    if (current && Array.from(current).length + part.length > max) {
      out.push(current);
      current = '';
    }
    while (part.length > max) {
      if (current) {
        out.push(current);
        current = '';
      }
      out.push(part.splice(0, max).join(''));
    }
    current += part.join('');
  }
  if (current) out.push(current);
  return out;
}

function align(source, words) {
  let cursor = 0;
  const out = [];
  for (const word of Array.isArray(words) ? words : []) {
    if (!word || typeof word.text !== 'string' || !word.text) continue;
    const at = source.indexOf(word.text, cursor);
    if (at < 0) continue;
    if (at > cursor) out.push({ text: source.slice(cursor, at), pinyin: '', meaning: '', role: 'other' });
    out.push({
      text: word.text,
      pinyin: String(word.pinyin || ''),
      meaning: String(word.meaning || ''),
      role: ['subject', 'predicate'].includes(word.role) ? word.role : 'other',
    });
    cursor = at + word.text.length;
  }
  if (cursor < source.length) out.push({ text: source.slice(cursor), pinyin: '', meaning: '', role: 'other' });
  return out.length ? out : [{ text: source, pinyin: '', meaning: '', role: 'other' }];
}

function incompleteWords(words) {
  return words.some(word => HAN.test(word.text) && (!word.pinyin.trim() || !word.meaning.trim()));
}

async function ai(messages, { ocr = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 35000);
  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: ocr ? OCR_MODEL : MODEL,
        temperature: 0,
        max_tokens: ocr ? 2400 : 6000,
        response_format: { type: 'json_object' },
        messages,
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw Error(`AI HTTP ${response.status}`);
    const body = await response.json();
    return JSON.parse(body.choices?.[0]?.message?.content || '{}');
  } finally {
    clearTimeout(timer);
  }
}

const prompt = `You are an expert Chinese tutor. Return JSON only in this shape: {"sentences":[{"text":"an exact consecutive substring of the input","ko":"complete natural Korean translation of this sentence","en":"complete natural English translation of this sentence","words":[{"text":"one exact Chinese word or punctuation span","pinyin":"contextual tone-marked pinyin, or empty only for punctuation","meaning":"concise Korean meaning, or empty only for punctuation","role":"subject|predicate|other"}]}]}.
Support both Simplified and Traditional Chinese. Split at existing sentence punctuation and infer natural sentence boundaries in unpunctuated text. Preserve every source character, punctuation mark, whitespace, and original character form exactly. The concatenation of sentence text fields must equal the entire input exactly and in order.
Segment every Chinese word; do not omit words or combine a whole sentence into one token. Give contextual pinyin and a concise Korean meaning for every Chinese word. Use no Korean Hanja readings. Include punctuation in word text so word text concatenation exactly equals sentence text. Mark grammatical subjects and full predicates (including complements and objects) where clear; otherwise use other. Provide Korean and English translation for every sentence. Do not add grammar commentary or extra fields.`;

const ocrPrompt = `You are a meticulous Chinese OCR transcriber. Return JSON only as {"text":"..."}. Transcribe ALL visible Chinese text in reading order, preserving every Simplified or Traditional Chinese character, punctuation mark, paragraph break, and spacing exactly as shown. Do not translate, normalize, summarize, omit, or invent characters or punctuation.`;

function recover(chunk, data) {
  const result = [];
  let cursor = 0;
  const sentenceItems = Array.isArray(data?.sentences) ? data.sentences : [];

  for (const item of sentenceItems) {
    if (typeof item?.text !== 'string' || !item.text) continue;
    const at = chunk.indexOf(item.text, cursor);
    if (at < 0) continue;
    if (at > cursor) {
      const gap = chunk.slice(cursor, at);
      const words = align(gap, []);
      result.push({ text: gap, words, ko: '', en: '', warning: '일부 단어 분석 누락' });
    }
    const words = align(item.text, item.words);
    result.push({
      text: item.text,
      words,
      ko: typeof item.ko === 'string' ? item.ko : '',
      en: typeof item.en === 'string' ? item.en : '',
      ...((incompleteWords(words) || !item.ko || !item.en) ? { warning: '일부 단어 분석 누락' } : {}),
    });
    cursor = at + item.text.length;
  }

  if (cursor < chunk.length) {
    const gap = chunk.slice(cursor);
    const words = align(gap, []);
    result.push({ text: gap, words, ko: '', en: '', warning: '일부 단어 분석 누락' });
  }

  if (cursor === 0) {
    const words = align(chunk, data?.words);
    return [{
      text: chunk,
      words,
      ko: String(data?.ko || ''),
      en: String(data?.en || ''),
      warning: '문장 경계 또는 단어 분석 확인 필요',
    }];
  }
  return result;
}

async function analyze(chunk) {
  try {
    const data = await ai([
      { role: 'system', content: prompt },
      { role: 'user', content: chunk },
    ]);
    return recover(chunk, data);
  } catch (error) {
    return [{
      text: chunk,
      words: align(chunk, []),
      ko: '',
      en: '',
      error: error.message,
    }];
  }
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if (!process.env.OPENAI_API_KEY) return res.status(503).json({ error: 'OPENAI_API_KEY 미설정' });

  try {
    const { text, image } = req.body || {};
    if (image) {
      if (typeof image !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(image) || image.length > 11000000) {
        return res.status(400).json({ error: '이미지 크기/형식 오류' });
      }
      const data = await ai([
        { role: 'system', content: ocrPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Transcribe the complete image faithfully.' },
            { type: 'image_url', image_url: { url: image, detail: 'high' } },
          ],
        },
      ], { ocr: true });
      return res.json({ text: typeof data.text === 'string' ? data.text : '' });
    }
    if (typeof text !== 'string' || !text.trim() || text.length > 4000) {
      return res.status(400).json({ error: '텍스트는 1~4000자로 입력' });
    }

    const inputChunks = chunks(text);
    const sentences = [];
    for (let i = 0; i < inputChunks.length; i += 3) {
      const groups = await Promise.all(inputChunks.slice(i, i + 3).map(analyze));
      for (const group of groups) sentences.push(...group);
    }
    return res.json({
      sentences,
      partial: sentences.some(sentence =>
        sentence.error || sentence.warning || incompleteWords(sentence.words) || !sentence.ko || !sentence.en),
    });
  } catch (error) {
    return res.status(502).json({ error: error.name === 'AbortError' ? 'AI 시간 초과' : error.message });
  }
};

module.exports._test = { chunks, align, recover, prompt, ocrPrompt };
