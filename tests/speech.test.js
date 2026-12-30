const { test } = require('node:test');
const assert = require('node:assert/strict');
const { splitSpeech, createSpeaker } = require('../public/speech');

test('long Chinese speech is split without losing text and prefers punctuation', () => {
  const text = '你'.repeat(60) + '，' + '好'.repeat(140);
  const parts = splitSpeech(text);
  assert.equal(parts.join(''), text);
  assert.ok(parts.every(part => Array.from(part).length <= 100));
  assert.equal(parts[0], '你'.repeat(60) + '，');
});

test('sentence playback queues short utterances in order with Chinese voice settings', () => {
  class Utterance {
    constructor(text) { this.text = text; }
  }
  const spoken = [];
  const synthesis = { cancel() {}, speak(utterance) { spoken.push(utterance); } };
  const speak = createSpeaker(synthesis, Utterance);
  const text = '你'.repeat(220);

  speak(text);
  assert.equal(spoken.length, 1);
  assert.equal(spoken[0].text, '你'.repeat(100));
  assert.equal(spoken[0].lang, 'zh-CN');
  assert.equal(spoken[0].rate, 0.9);
  spoken[0].onend();
  assert.equal(spoken.length, 2);
  spoken[1].onend();
  assert.equal(spoken.length, 3);
  assert.equal(spoken.map(utterance => utterance.text).join(''), text);
});

test('starting another pronunciation cancels stale queued sentence chunks', () => {
  class Utterance {
    constructor(text) { this.text = text; }
  }
  const spoken = [];
  let cancels = 0;
  const synthesis = {
    cancel() { cancels++; },
    speak(utterance) { spoken.push(utterance); },
  };
  const speak = createSpeaker(synthesis, Utterance);

  speak('你'.repeat(220));
  const oldChunk = spoken[0];
  speak('你好');
  oldChunk.onend();

  assert.equal(cancels, 2);
  assert.equal(spoken.length, 2);
  assert.equal(spoken[1].text, '你好');
});
