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
          words: [{ text, pinyin: 'wǒ', meaning: '나', role: 'subject' }],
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

test('one AI request failure does not discard successful or failed source chunks', async () => {
  const source = '我'.repeat(301);
  await withMockedFetch(async (_url, options) => {
    const text = JSON.parse(options.body).messages.at(-1).content;
    if (text.length === 1) throw Error('temporary AI failure');
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ sentences: [{
          text,
          ko: '나.',
          en: 'I.',
          words: [{ text, pinyin: 'wǒ', meaning: '나', role: 'subject' }],
        }] }) } }],
      }),
    };
  }, async () => {
    const res = response();
    await handler({ method: 'POST', body: { text: source } }, res);
    assert.equal(res.code, 200);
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
