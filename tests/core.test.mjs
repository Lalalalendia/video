import test from 'node:test';
import assert from 'node:assert/strict';
import {captions,clock,crop,intervals,parseTime,split} from '../web/core.js';

test('timecodes round-trip even after a day',()=>{
  for(const ms of [0,1,1185,59999,60000,3600001,97099152])assert.equal(parseTime(clock(ms)),ms);
  assert.throws(()=>parseTime('13:60'));
});
test('overlap, nesting, duplicates',()=>{
  const items=intervals('00:10 — 00:45 Hello\n00:25 — 00:32 Дубль\n32,65,Final\n32,65,Copy',65000);
  assert.deepEqual(items.map(c=>[c.start,c.end]),[[10000,45000],[25000,32000],[32000,65000],[32000,65000]]);
  assert.throws(()=>intervals('0,60\n-1,-5',60000));
});
test('SRT and VTT',()=>{
  const [a]=captions('1\r\n00:01:02,005 --> 00:01:03,000\r\n<b>Привет</b>');
  assert.deepEqual(a,{start:62005,end:63000,text:'Привет'});
  assert.equal(captions('WEBVTT\n\n00:03.200 --> 00:04.510 align:start\nTwo\nlines')[0].text,'Two\nlines');
});
test('auto cuts cover EOF and preserve overlap',()=>{
  const v=split(3600000,30000,5000);
  assert.equal(v.length,144);
  assert.equal(v.at(-1).end,3600000);
  assert.ok(v.every((c,i)=>!i||c.start===v[i-1].end-5000));
  assert.throws(()=>split(5000,1000,1000));
});
test('snap to silence',()=>{
  const signal=Array(600).fill(170);signal.fill(0,315,320);
  const items=split(60000,30000,0,signal);
  assert.ok(items[0].end>=31500&&items[0].end<32000);
  assert.equal(items[1].start,items[0].end);
});
test('vertical frame reaches right edge after pan',()=>{
  const clip={start:100,end:5100,x:0,pan:1,zoom:1,y:.5};
  const r=crop(1920,1080,clip,5100);
  assert.equal(r.w+r.x,1920);assert.equal(r.h,1080);
  assert.equal(crop(1920,1080,clip,2600).x,r.x/2);
});
