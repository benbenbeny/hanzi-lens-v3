const {test}=require('node:test'),assert=require('node:assert/strict'),{align,parts}=require('../api/analyze')._test;
test('50 characters one request',()=>{const s='我今天在学校学习中文。'.repeat(5);assert.deepEqual(parts(s),[s])});
test('long source preserved',()=>{const s='我们一起学习中文。'.repeat(100);assert.equal(parts(s).join(''),s)});
test('punctuation mismatch does not destroy analysis',()=>{const s='我学习中文。';const a=align(s,[{text:'我',pinyin:'wǒ',role:'subject'},{text:'学习',pinyin:'xué xí',role:'predicate'},{text:'中文',pinyin:'zhōng wén',role:'other'}]);assert.equal(a.map(x=>x.text).join(''),s);assert.equal(a[1].role,'predicate')});
test('entirely invalid segments preserve source',()=>{assert.equal(align('你好！',[{text:'再见',role:'other'}]).map(x=>x.text).join(''),'你好！')});
