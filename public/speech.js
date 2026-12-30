function splitSpeech(text, maxLength = 100) {
  if (!Number.isInteger(maxLength) || maxLength < 1) throw new RangeError('maxLength must be a positive integer');
  const chars = Array.from(text);
  const parts = [];
  let start = 0;
  while (start < chars.length) {
    let end = Math.min(start + maxLength, chars.length);
    if (end < chars.length) {
      const earliestBoundary = start + Math.floor(maxLength / 2);
      for (let i = end - 1; i >= earliestBoundary; i--) {
        if (/[。！？!?，,；;、\s]/u.test(chars[i])) {
          end = i + 1;
          break;
        }
      }
    }
    parts.push(chars.slice(start, end).join(''));
    start = end;
  }
  return parts;
}

function createSpeaker(synthesis, Utterance, { lang = 'zh-CN', rate = 0.9 } = {}) {
  let generation = 0;
  return text => {
    if (typeof text !== 'string' || !text.trim() || !synthesis || !Utterance) return;
    const activeGeneration = ++generation;
    synthesis.cancel();
    const parts = splitSpeech(text);
    let index = 0;

    function speakNext() {
      if (activeGeneration !== generation || index >= parts.length) return;
      const utterance = new Utterance(parts[index++]);
      utterance.lang = lang;
      utterance.rate = rate;
      utterance.onend = speakNext;
      utterance.onerror = event => {
        if (activeGeneration === generation && event.error !== 'canceled' && event.error !== 'interrupted') {
          speakNext();
        }
      };
      synthesis.speak(utterance);
    }

    speakNext();
  };
}

if (typeof module !== 'undefined') module.exports = { splitSpeech, createSpeaker };
if (typeof window !== 'undefined') {
  window.HanziSpeech = { splitSpeech, createSpeaker };
}
