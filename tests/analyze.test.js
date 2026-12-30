const {test}=require('node:test'),assert=require('node:assert/strict'),{align,split}=require('../api/analyze')._test;
test('50 characters one request',()=>{const s='我今天在学校学习中文。'.repeat(5);assert.deepEqual(split(s),[s])});
test('long source preserved',()=>{const s='我们一起学习中文。'.repeat(100);assert.equal(split(s).join(''),s)});
test('word grouping and original preserved',()=>{const s='我学习中文。';const a=align(s,[{text:'我',meaning:'나',pinyin:'wǒ',role:'subject'},{text:'学习',meaning:'공부하다',pinyin:'xué xí',role:'predicate'},{text:'中文',meaning:'중국어',pinyin:'zhōng wén',role:'other'}]);assert.equal(a.map(x=>x.text).join(''),s);assert.equal(a[1].meaning,'공부하다')});
test('bad segment does not discard source',()=>{assert.equal(align('你好！',[{text:'再见',role:'other'}]).map(x=>x.text).join(''),'你好！')});
