const {test}=require('node:test');const assert=require('node:assert/strict');const {chunks,valid}=require('../api/analyze')._test;
test('50 Chinese chars are kept in one request',()=>{const s='我今天在学校学习中文。'.repeat(5);assert.equal(chunks(s).length,1);assert.equal(chunks(s)[0],s)});
test('long text chunking preserves exact text',()=>{const s='这是一个测试！'.repeat(100);assert.equal(chunks(s).join(''),s)});
test('reject missing or changed characters',()=>{assert.equal(valid('学习',{segments:[{text:'学',pinyin:'xué',role:'predicate'}],ko:'공부',en:'study'}),false)});
test('accept exact aligned segments',()=>{assert.equal(valid('学习',{segments:[{text:'学习',pinyin:'xué xí',role:'predicate'}],ko:'공부하다',en:'study'}),true)});
