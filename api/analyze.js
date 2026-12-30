const MODEL = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const OCR_MODEL = process.env.OPENAI_OCR_MODEL || MODEL;
const MAX_CHUNK_LENGTH = 300;
const SENTENCE_END = new Set(Array.from('。！？!?…'));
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
  const compact = [];
  let leadingWhitespace = '';
  for (const word of out.length ? out : [{ text: source, pinyin: '', meaning: '', role: 'other' }]) {
    if (/^\s*$/u.test(word.text)) {
      if (compact.length) compact[compact.length - 1].text += word.text;
      else leadingWhitespace += word.text;
      continue;
    }
    word.text = leadingWhitespace + word.text;
    leadingWhitespace = '';
    compact.push(word);
  }
  if (leadingWhitespace) {
    if (compact.length) compact[compact.length - 1].text += leadingWhitespace;
    else compact.push({ text: leadingWhitespace, pinyin: '', meaning: '', role: 'other' });
  }
  return compact;
}

function incompleteWords(words) {
  return words.some(word => HAN.test(word.text) && (!word.pinyin.trim() || !word.meaning.trim()));
}

function undersegmented(text, words) {
  const hanCount = Array.from(text).filter(character => HAN.test(character)).length;
  const hanWords = words.filter(word => HAN.test(word.text));
  return hanCount >= 6 && hanWords.length === 1
    && Array.from(hanWords[0].text).filter(character => HAN.test(character)).length >= 6;
}

function needsRepair(sentence) {
  if (!HAN.test(sentence.text)) return false;
  return sentence.error || sentence.warning || incompleteWords(sentence.words)
    || undersegmented(sentence.text, sentence.words) || !sentence.ko || !sentence.en;
}

function isComplete(sentence) {
  return !sentence.error && !sentence.warning && !incompleteWords(sentence.words)
    && !undersegmented(sentence.text, sentence.words) && !!sentence.ko && !!sentence.en;
}

function quality(sentences) {
  return sentences.reduce((score, sentence) => {
    const annotatedHan = sentence.words.reduce((total, word) =>
      total + (HAN.test(word.text) && word.pinyin.trim() && word.meaning.trim()
        ? Array.from(word.text).filter(character => HAN.test(character)).length
        : 0), 0);
    return score + annotatedHan * 10 + (sentence.ko ? 1 : 0) + (sentence.en ? 1 : 0);
  }, 0);
}

async function mapConcurrent(items, limit, callback) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await callback(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

async function ai(messages, { ocr = false, timeoutMs = 35000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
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
Support both Simplified and Traditional Chinese. Split sentences only at full stops, question marks, and exclamation marks. Commas and semicolons join clauses within the same sentence; do not turn each clause into a separate sentence. If sentence punctuation is absent, infer a boundary only between complete, independent sentences. Preserve every source character, punctuation mark, whitespace, and original character form exactly. The concatenation of sentence text fields must equal the entire input exactly and in order.
Segment every Chinese word; do not omit words or combine a whole sentence into one token. Give contextual pinyin and a concise Korean meaning for every Chinese word. Use no Korean Hanja readings. Include punctuation in word text so word text concatenation exactly equals sentence text. Mark grammatical subjects and full predicates (including complements and objects) where clear; otherwise use other. Provide Korean and English translation for every sentence. Do not add grammar commentary or extra fields.`;

const repairPrompt = `${prompt}
This is a repair request because the previous result was incomplete. Analyze the entire input; return one complete sentence entry (unless terminal sentence punctuation clearly separates multiple sentences), with every Chinese word segmented and annotated. Never return an empty words array for Chinese text.`;

const ocrPrompt = `You are a meticulous Chinese OCR transcriber. Return JSON only as {"text":"..."}. Transcribe ALL visible Chinese text in reading order, preserving every Simplified or Traditional Chinese character, punctuation mark, paragraph break, and spacing exactly as shown. Do not translate, normalize, summarize, omit, or invent characters or punctuation.`;

function withoutClosingPunctuation(text) {
  const chars = Array.from(text.trimEnd());
  while (chars.length && CLOSING_PUNCTUATION.has(chars[chars.length - 1])) chars.pop();
  return chars.join('').trimEnd();
}

function recover(chunk, data) {
  const result = [];
  let cursor = 0;
  let prefix = '';
  const sentenceItems = Array.isArray(data?.sentences) ? data.sentences : [];

  function append(sentence) {
    const previous = result[result.length - 1];
    const previousEnd = previous ? withoutClosingPunctuation(previous.text) : '';
    const currentStart = sentence.text.trimStart();
    const continuesPrevious = /[,，、;；:：]$/u.test(previousEnd || '')
      || /^[,，、;；:：]/u.test(currentStart);
    if (previous && continuesPrevious) {
      previous.text += sentence.text;
      previous.words = align(previous.text, [...previous.words, ...sentence.words]);
      previous.ko = [previous.ko, sentence.ko].filter(Boolean).join(' ');
      previous.en = [previous.en, sentence.en].filter(Boolean).join(' ');
      if (sentence.warning) previous.warning = sentence.warning;
      if (sentence.error) previous.error = sentence.error;
    } else {
      result.push(sentence);
    }
  }

  for (const item of sentenceItems) {
    if (typeof item?.text !== 'string' || !item.text) continue;
    const at = chunk.indexOf(item.text, cursor);
    if (at < 0) continue;
    if (at > cursor) {
      const gap = chunk.slice(cursor, at);
      if (!HAN.test(gap)) {
        prefix += gap;
      } else {
        append({ text: gap, words: align(gap, []), ko: '', en: '', warning: '일부 단어 분석 누락' });
      }
    }
    if (!item.text.trim()) {
      prefix += item.text;
      cursor = at + item.text.length;
      continue;
    }
    const text = prefix + item.text;
    prefix = '';
    const words = align(text, item.words);
    append({
      text,
      words,
      ko: typeof item.ko === 'string' ? item.ko : '',
      en: typeof item.en === 'string' ? item.en : '',
      ...((incompleteWords(words) || undersegmented(item.text, words) || !item.ko || !item.en)
        ? { warning: '일부 단어 분석 누락' }
        : {}),
    });
    cursor = at + item.text.length;
  }

  if (cursor < chunk.length) {
    const gap = chunk.slice(cursor);
    if (!HAN.test(gap) && result.length) {
      const previous = result[result.length - 1];
      previous.text += prefix + gap;
      previous.words = align(previous.text, previous.words);
      prefix = '';
    } else if (HAN.test(gap)) {
      const text = prefix + gap;
      prefix = '';
      append({ text, words: align(text, []), ko: '', en: '', warning: '일부 단어 분석 누락' });
    }
  }

  if (prefix && result.length) {
    const previous = result[result.length - 1];
    previous.text += prefix;
    previous.words = align(previous.text, previous.words);
    prefix = '';
  }

  if (cursor === 0) {
    const words = align(chunk, [
      ...(Array.isArray(data?.words) ? data.words : []),
      ...sentenceItems.flatMap(item => Array.isArray(item?.words) ? item.words : []),
    ]);
    return [{
      text: chunk,
      words,
      ko: String(data?.ko || sentenceItems.map(item => item?.ko || '').filter(Boolean).join(' ')),
      en: String(data?.en || sentenceItems.map(item => item?.en || '').filter(Boolean).join(' ')),
      warning: '문장 경계 또는 단어 분석 확인 필요',
    }];
  }
  if (!result.length) {
    return [{
      text: chunk,
      words: align(chunk, sentenceItems.flatMap(item => Array.isArray(item?.words) ? item.words : [])),
      ko: '',
      en: '',
      warning: '문장 분석 응답이 비어 있어 원문을 유지했습니다.',
    }];
  }
  const visible = result.filter(sentence => sentence.text.trim() || sentence.words.some(word => HAN.test(word.text)));
  return visible.length ? visible : [{
    text: chunk,
    words: align(chunk, sentenceItems.flatMap(item => Array.isArray(item?.words) ? item.words : [])),
    ko: '',
    en: '',
    warning: '문장 분석 응답이 비어 있어 원문을 유지했습니다.',
  }];
}

async function analyze(chunk) {
  let initial;
  try {
    const data = await ai([
      { role: 'system', content: prompt },
      { role: 'user', content: chunk },
    ]);
    initial = recover(chunk, data);
  } catch (error) {
    initial = [{
      text: chunk,
      words: align(chunk, []),
      ko: '',
      en: '',
      error: error.message,
    }];
  }
  const repaired = await Promise.all(initial.map(async sentence => {
    if (!needsRepair(sentence)) return [sentence];
    try {
      const data = await ai([
        { role: 'system', content: repairPrompt },
        { role: 'user', content: sentence.text },
      ], { timeoutMs: 12000 });
      const result = recover(sentence.text, data);
      if (result.every(isComplete) || quality(result) > quality([sentence])) return result;
      return [sentence];
    } catch (error) {
      return [{
        ...sentence,
        error: sentence.error || `재분석 실패: ${error.message}`,
      }];
    }
  }));
  return repaired.flat();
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
    const groups = await mapConcurrent(inputChunks, 5, analyze);
    for (const group of groups) sentences.push(...group);
    return res.json({
      sentences,
      partial: sentences.some(sentence =>
        sentence.error || sentence.warning || incompleteWords(sentence.words) || !sentence.ko || !sentence.en),
    });
  } catch (error) {
    return res.status(502).json({ error: error.name === 'AbortError' ? 'AI 시간 초과' : error.message });
  }
};

module.exports._test = { chunks, align, recover, prompt, ocrPrompt, mapConcurrent };
