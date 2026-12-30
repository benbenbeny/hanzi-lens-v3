const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chunks, align, recover, prompt, ocrPrompt } = require('../api/analyze')._test;

test('50, 100, and 300 characters each fit in one analysis request', () => {
  for (const length of [50, 100, 300]) {
    const text = '我'.repeat(length);
    assert.deepEqual(chunks(text), [text]);
  }
});

test('punctuation and source text are preserved, including leading punctuation', () => {
  const text = '，？！“你好。”\n謝謝！';
  const parts = chunks(text);
  assert.equal(parts.join(''), text);
  assert.deepEqual(parts, [text]);
});

test('long unpunctuated text stays together instead of splitting a possible sentence', () => {
  const text = '我們找到袋鼠拍了照片完成了任務'.repeat(30);
  const parts = chunks(text);
  assert.equal(parts.length, 1);
  assert.equal(parts.join(''), text);
});

test('a sentence longer than 300 characters is never cut in the middle', () => {
  const first = '我'.repeat(350) + '。';
  const second = '然後我們回家。';
  assert.deepEqual(chunks(first + second), [first, second]);
});

test('alignment retains source characters omitted or mismatched by AI', () => {
  const source = '我們找到袋鼠。';
  const words = align(source, [
    { text: '我們', pinyin: 'wǒ men', meaning: '우리', role: 'subject' },
    { text: '错', pinyin: 'cuò', meaning: '틀리다', role: 'other' },
    { text: '袋鼠', pinyin: 'dài shǔ', meaning: '캥거루', role: 'other' },
  ]);
  assert.equal(words.map(word => word.text).join(''), source);
});

test('partial AI sentence response preserves omitted source and flags partial analysis', () => {
  const source = '你好。謝謝！';
  const result = recover(source, {
    sentences: [{ text: '你好。', ko: '안녕.', en: 'Hello.', words: [
      { text: '你好', pinyin: 'nǐ hǎo', meaning: '안녕', role: 'other' },
      { text: '。', pinyin: '', meaning: '', role: 'other' },
    ] }],
  });
  assert.equal(result.map(sentence => sentence.text).join(''), source);
  assert.ok(result.some(sentence => sentence.warning));
  assert.equal(result[0].ko, '안녕.');
  assert.equal(result[1].text, '謝謝！');
});

test('clauses split by AI at commas are rejoined into one sentence', () => {
  const source = '我们拍了照，完成了任务，急忙赶回起点。';
  const result = recover(source, {
    sentences: [
      { text: '我们拍了照，', ko: '우리는 사진을 찍었다,', en: 'We took photos,', words: [
        { text: '我们', pinyin: 'wǒ men', meaning: '우리', role: 'subject' },
        { text: '拍了照', pinyin: 'pāi le zhào', meaning: '사진을 찍다', role: 'predicate' },
        { text: '，', pinyin: '', meaning: '', role: 'other' },
      ] },
      { text: '完成了任务，', ko: '임무를 완수했다,', en: 'completed the task,', words: [
        { text: '完成了', pinyin: 'wán chéng le', meaning: '완수하다', role: 'predicate' },
        { text: '任务', pinyin: 'rèn wu', meaning: '임무', role: 'other' },
        { text: '，', pinyin: '', meaning: '', role: 'other' },
      ] },
      { text: '急忙赶回起点。', ko: '서둘러 출발점으로 돌아갔다.', en: 'then hurried back to the starting point.', words: [
        { text: '急忙', pinyin: 'jí máng', meaning: '급히', role: 'other' },
        { text: '赶回', pinyin: 'gǎn huí', meaning: '서둘러 돌아가다', role: 'predicate' },
        { text: '起点', pinyin: 'qǐ diǎn', meaning: '출발점', role: 'other' },
        { text: '。', pinyin: '', meaning: '', role: 'other' },
      ] },
    ],
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].text, source);
  assert.equal(result[0].words.map(word => word.text).join(''), source);
  assert.equal(result[0].ko, '우리는 사진을 찍었다, 임무를 완수했다, 서둘러 출발점으로 돌아갔다.');
});

test('omitted line breaks do not create whitespace-only result cards or blank word boxes', () => {
  const source = '\n我们拍了照，完成了任务。\n';
  const result = recover(source, {
    sentences: [
      { text: '我们拍了照，', ko: '사진을 찍었다,', en: 'Took photos,', words: [
        { text: '我们', pinyin: 'wǒ men', meaning: '우리', role: 'subject' },
        { text: '拍了照', pinyin: 'pāi le zhào', meaning: '사진을 찍다', role: 'predicate' },
        { text: '，', pinyin: '', meaning: '', role: 'other' },
      ] },
      { text: '完成了任务。', ko: '임무를 완수했다.', en: 'Completed the task.', words: [
        { text: '完成了', pinyin: 'wán chéng le', meaning: '완수하다', role: 'predicate' },
        { text: '任务', pinyin: 'rèn wu', meaning: '임무', role: 'other' },
        { text: '。', pinyin: '', meaning: '', role: 'other' },
      ] },
    ],
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].text, source);
  assert.equal(result[0].words.map(word => word.text).join(''), source);
  assert.ok(result[0].words.every(word => word.text.trim()));
});

test('whitespace-only AI sentence entries attach to real text instead of producing blank cards', () => {
  const source = '\n你好。\n';
  const result = recover(source, {
    sentences: [
      { text: '\n', ko: '', en: '', words: [] },
      { text: '你好。', ko: '안녕.', en: 'Hello.', words: [
        { text: '你好', pinyin: 'nǐ hǎo', meaning: '안녕', role: 'other' },
        { text: '。', pinyin: '', meaning: '', role: 'other' },
      ] },
      { text: '\n', ko: '', en: '', words: [] },
    ],
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].text, source);
  assert.equal(result[0].words.map(word => word.text).join(''), source);
  assert.ok(result[0].words.every(word => word.text.trim()));
});

test('multiple inferred sentences stay separate and in source order', () => {
  const source = '今天我们去公园明天我去学校';
  const result = recover(source, {
    sentences: [
      { text: '今天我们去公园', ko: '오늘 우리는 공원에 간다.', en: 'We are going to the park today.', words: [] },
      { text: '明天我去学校', ko: '내일 나는 학교에 간다.', en: 'I am going to school tomorrow.', words: [] },
    ],
  });
  assert.deepEqual(result.map(sentence => sentence.text), ['今天我们去公园', '明天我去学校']);
  assert.equal(result.map(sentence => sentence.text).join(''), source);
});

test('bad sentence boundary retains all original text and any available translation', () => {
  const source = '我们找到袋鼠。';
  const result = recover(source, {
    ko: '우리는 캥거루를 찾았다.',
    en: 'We found a kangaroo.',
    sentences: [{ text: '我们找到了袋鼠。', ko: '우리는 캥거루를 찾았다.', en: 'We found a kangaroo.' }],
  });
  assert.equal(result.map(sentence => sentence.text).join(''), source);
  assert.equal(result[0].ko, '우리는 캥거루를 찾았다.');
});

test('prompt explicitly requires both scripts, contextual word details, and no commentary', () => {
  assert.match(prompt, /Simplified and Traditional/);
  assert.match(prompt, /contextual tone-marked pinyin/);
  assert.match(prompt, /Korean meaning/);
  assert.match(prompt, /Do not add grammar commentary/);
  assert.match(ocrPrompt, /punctuation mark/);
});
