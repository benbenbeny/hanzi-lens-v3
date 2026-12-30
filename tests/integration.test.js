const { test } = require('node:test');
const assert = require('node:assert/strict');
const handler = require('../api/analyze');

function response() {
  return {
    code: 200,
    headers: {},
    status(status) { this.code = status; return this; },
    setHeader(name, value) { this.headers[name] = value; return this; },
    json(body) { this.body = body; return this; },
  };
}

function mockAI(result, onRequest = () => {}) {
  return async (_url, options) => {
    const request = JSON.parse(options.body);
    onRequest(request);
    return {
      ok: true,
      json: async () => ({ choices: [{ message: { content: JSON.stringify(result) } }] }),
    };
  };
}

async function withMockedFetch(fetch, callback) {
  const originalFetch = global.fetch;
  const originalKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-only';
  global.fetch = fetch;
  try {
    await callback();
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalKey;
  }
}

test('50, 100, and 300 character requests preserve text; timings are mocked only', async () => {
  await withMockedFetch(mockAI({}), async () => {
    for (const length of [50, 100, 300]) {
      const text = '我'.repeat(length);
      let calls = 0;
      global.fetch = mockAI({
        sentences: [{
          text,
          ko: '나.',
          en: 'I.',
          words: Array.from({ length }, () => ({
            text: '我',
            pinyin: 'wǒ',
            meaning: '나',
            role: 'subject',
          })),
        }],
      }, request => {
        calls++;
        assert.equal(request.messages.at(-1).content, text);
        assert.equal(request.max_tokens, 6000);
      });

      const start = performance.now();
      const res = response();
      await handler({ method: 'POST', body: { text } }, res);
      const elapsed = performance.now() - start;
      assert.equal(res.code, 200);
      assert.equal(res.body.partial, false);
      assert.equal(res.body.sentences.map(sentence => sentence.text).join(''), text);
      assert.equal(calls, 1);
      console.log(`MOCK handler elapsed for ${length} chars: ${elapsed.toFixed(2)} ms (not live API performance)`);
    }
  });
});

test('long text analyzes up to five chunks in parallel while preserving order', async () => {
  const text = '我。'.repeat(6);
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  await withMockedFetch(async (_url, options) => {
    const chunk = JSON.parse(options.body).messages.at(-1).content;
    active++;
    calls++;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 10));
    active--;
    const words = Array.from(chunk, character => character === '。'
      ? { text: character, pinyin: '', meaning: '', role: 'other' }
      : { text: character, pinyin: 'wǒ', meaning: '나', role: 'other' });
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ sentences: [{
          text: chunk,
          ko: '나.',
          en: 'I.',
          words,
        }] }) } }],
      }),
    };
  }, async () => {
    const res = response();
    await handler({ method: 'POST', body: { text } }, res);
    assert.equal(res.code, 200);
    assert.equal(calls, 6);
    assert.equal(maxActive, 5);
    assert.equal(res.body.sentences.map(sentence => sentence.text).join(''), text);
    assert.equal(res.body.partial, false);
  });
});

test('punctuation-free input is not lost when the AI response is incomplete', async () => {
  const source = '我們找到袋鼠拍了照片完成了任務';
  await withMockedFetch(mockAI({
    sentences: [{
      text: '我們找到袋鼠',
      ko: '우리는 캥거루를 찾았다.',
      en: 'We found a kangaroo.',
      words: [{ text: '我們', pinyin: 'wǒ men', meaning: '우리', role: 'subject' }],
    }],
  }), async () => {
    const res = response();
    await handler({ method: 'POST', body: { text: source } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.sentences.map(sentence => sentence.text).join(''), source);
    assert.equal(res.body.partial, true);
  });
});

test('complete comma-linked clauses return one sentence card with translations', async () => {
  const text = '我们拍了照，完成了任务，急忙赶回起点。';
  await withMockedFetch(mockAI({
    sentences: [
      { text: '我们拍了照，', ko: '사진을 찍었다,', en: 'Took photos,', words: [
        { text: '我们', pinyin: 'wǒ men', meaning: '우리', role: 'subject' },
        { text: '拍了照', pinyin: 'pāi le zhào', meaning: '사진을 찍다', role: 'predicate' },
        { text: '，', pinyin: '', meaning: '', role: 'other' },
      ] },
      { text: '完成了任务，', ko: '임무를 완수했다,', en: 'completed the task,', words: [
        { text: '完成了', pinyin: 'wán chéng le', meaning: '완수하다', role: 'predicate' },
        { text: '任务', pinyin: 'rèn wu', meaning: '임무', role: 'other' },
        { text: '，', pinyin: '', meaning: '', role: 'other' },
      ] },
      { text: '急忙赶回起点。', ko: '서둘러 출발점으로 돌아갔다.', en: 'hurried back to the starting point.', words: [
        { text: '急忙', pinyin: 'jí máng', meaning: '급히', role: 'other' },
        { text: '赶回', pinyin: 'gǎn huí', meaning: '서둘러 돌아가다', role: 'predicate' },
        { text: '起点', pinyin: 'qǐ diǎn', meaning: '출발점', role: 'other' },
        { text: '。', pinyin: '', meaning: '', role: 'other' },
      ] },
    ],
  }), async () => {
    const res = response();
    await handler({ method: 'POST', body: { text } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.sentences.length, 1);
    assert.equal(res.body.sentences[0].text, text);
    assert.ok(res.body.sentences[0].ko);
    assert.ok(res.body.sentences[0].en);
    assert.equal(res.body.partial, false);
  });
});

test('incomplete sentence analysis is retried and completed without losing source text', async () => {
  const text = '我们虽然没有得到第一名，但是仍然很开心。';
  let calls = 0;
  const originalResponse = {
    sentences: [{ text, ko: '', en: '', words: [] }],
  };
  const repairedResponse = {
    sentences: [{
      text,
      ko: '우리는 비록 1등을 하지 못했지만 그래도 매우 기쁘다.',
      en: 'Although we did not get first place, we are still very happy.',
      words: [
        { text: '我们', pinyin: 'wǒ men', meaning: '우리', role: 'subject' },
        { text: '虽然', pinyin: 'suī rán', meaning: '비록', role: 'other' },
        { text: '没有', pinyin: 'méi yǒu', meaning: '~하지 못하다', role: 'other' },
        { text: '得到', pinyin: 'dé dào', meaning: '얻다', role: 'predicate' },
        { text: '第一名', pinyin: 'dì yī míng', meaning: '1등', role: 'other' },
        { text: '，', pinyin: '', meaning: '', role: 'other' },
        { text: '但是', pinyin: 'dàn shì', meaning: '하지만', role: 'other' },
        { text: '仍然', pinyin: 'réng rán', meaning: '여전히', role: 'other' },
        { text: '很', pinyin: 'hěn', meaning: '매우', role: 'other' },
        { text: '开心', pinyin: 'kāi xīn', meaning: '기쁘다', role: 'predicate' },
        { text: '。', pinyin: '', meaning: '', role: 'other' },
      ],
    }],
  };
  await withMockedFetch(async (_url, options) => {
    const request = JSON.parse(options.body);
    calls++;
    const isRepair = request.messages[0].content.includes('repair request');
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify(isRepair ? repairedResponse : originalResponse) } }],
      }),
    };
  }, async () => {
    const res = response();
    await handler({ method: 'POST', body: { text } }, res);
    assert.equal(res.code, 200);
    assert.equal(calls, 2);
    assert.equal(res.body.sentences.length, 1);
    assert.equal(res.body.sentences[0].text, text);
    assert.equal(res.body.sentences[0].words.map(word => word.text).join(''), text);
    assert.equal(res.body.sentences[0].ko, repairedResponse.sentences[0].ko);
    assert.equal(res.body.partial, false);
  });
});

test('one AI request failure does not discard successful or failed source chunks', async () => {
  const source = '我'.repeat(300) + '。我';
  let calls = 0;
  await withMockedFetch(async (_url, options) => {
    const text = JSON.parse(options.body).messages.at(-1).content;
    calls++;
    if (text.length === 1) throw Error('temporary AI failure');
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ sentences: [{
          text,
          ko: '나.',
          en: 'I.',
          words: Array.from(text, character => character === '。'
            ? { text: character, pinyin: '', meaning: '', role: 'other' }
            : { text: character, pinyin: 'wǒ', meaning: '나', role: 'subject' }),
        }] }) } }],
      }),
    };
  }, async () => {
    const res = response();
    await handler({ method: 'POST', body: { text: source } }, res);
    assert.equal(res.code, 200);
    assert.equal(calls, 2);
    assert.equal(res.body.sentences.map(sentence => sentence.text).join(''), source);
    assert.equal(res.body.partial, true);
    assert.ok(res.body.sentences.some(sentence => sentence.error === 'temporary AI failure'));
  });
});

test('OCR response preserves the complete Simplified and Traditional transcription', async () => {
  const transcription = '你好，世界！謝謝。';
  await withMockedFetch(mockAI({ text: transcription }, request => {
    assert.match(request.messages[0].content, /punctuation mark/);
    assert.equal(request.messages[1].content[1].image_url.detail, 'high');
  }), async () => {
    const res = response();
    await handler({ method: 'POST', body: { image: 'data:image/jpeg;base64,ZmFrZQ==' } }, res);
    assert.equal(res.code, 200);
    assert.equal(res.body.text, transcription);
  });
});
