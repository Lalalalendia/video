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

import {searchCues,normalizeTrack,cueIndex,asSrt,speechMoments,audioMoments} from '../web/moments.js';
const options={duration:3600000,length:10000,count:6};
test('source transcript survives retiming, overlap and SRT round trip',()=>{
  const text=normalizeTrack([
    {start:500,end:1500,text:'Мой ёж'}, {start:0,end:5000,text:'Разговор'},
    {start:3599100,end:3700000,text:'Финал'}
  ],options.duration);
  const get=cueIndex(text);
  assert.equal(get(700,750).length,2);
  assert.deepEqual(get(1500,2000),[text[0]]);
  assert.equal(get(5000,3599100).length,0);
  assert.equal(get(3599100,3600000)[0].end,3600000);
  assert.deepEqual(searchCues(text,'МОЙ ЕЖ'),[{q:text[1],id:1}]);
  assert.deepEqual(captions(asSrt(text)),text);
  assert.throws(()=>normalizeTrack([{start:500,end:1000,text:'тест'}],200));
  assert.throws(()=>normalizeTrack([{start:0,end:NaN,text:'тест'}],200));
});
test('text picks respect keywords, boundaries and duplicate suppression',()=>{
  const rows=[0,20000,1100000].map((start,i)=>({start,end:start+9200,
    text:i===2?'Восстанавливаем запись после сбоя компьютера.':'Почему при съёмке бывает пересвет и как его исправить?'}));
  const picks=speechMoments(rows,options);
  assert.equal(picks.length,2);
  assert.equal(picks[0].start,0);
  assert.equal(speechMoments(rows,{...options,keywords:'съемке, несуществующий'}).length,1);
  assert.equal(speechMoments(rows,{...options,keywords:'жасмин'}).length,0);
  assert.throws(()=>speechMoments(rows,{...options,count:51}));
});
test('hour long meeting with one mention near EOF',()=>{
  const rows=Array.from({length:1800},(_,i)=>({start:i*2000,end:i*2000+1900,
    text:i===1799?'Вопрос о продлении аренды помещения.':'Обсуждаем пункт '+i+' повестки дня.'}));
  const picks=speechMoments(rows,{...options,keywords:'аренды'});
  assert.equal(picks.length,1);
  assert.ok(picks[0].end>=3599900&&picks[0].end<=3600000);
  assert.ok(picks[0].start>=3586000);
});
test('sound picks ignore silence, constant tone and isolated spikes',()=>{
  const wave=new Uint8Array(36000);
  assert.deepEqual(audioMoments(wave,options),[]);
  wave.fill(170);
  assert.deepEqual(audioMoments(wave,options),[]);
  wave.fill(0);wave[10]=240;
  assert.deepEqual(audioMoments(wave,options),[]);
  for(let i=10000;i<10100;i++)wave[i]=100+i%4*32;
  const picks=audioMoments(wave,options);
  assert.equal(picks.length,1);assert.ok(picks[0].start<=1005000&&picks[0].end>=1005000);
});

import {validMotion} from '../web/core.js';
test('tracking agrees with the source clock after trimming',()=>{
  const clip={start:750,end:2200,x:0,pan:1,zoom:1,y:.5,motion:[[0,.25],[1000,.75],[3000,.25]]};
  assert.ok(validMotion(clip.motion,3000));
  assert.ok(!validMotion([[0,.2],[0,.3]],3000));
  assert.ok(!validMotion([[100,-1]],3000));
  for(const [t,pos] of [[750,.625],[1000,.75],[2000,.5],[3100,.25]]){
    const r=crop(1920,1080,clip,t);
    assert.ok(Math.abs((r.x+r.w/2)/1920-pos)<.00001);
  }
});
test('multi-row keyword and exact end of phrase',()=>{
  const rows=[{start:0,end:3000,text:'Где проходит первая'},
    {start:3000,end:5900,text:'съёмка этого фильма?'},{start:5900,end:9600,text:'На набережной.'}];
  const picks=speechMoments(rows,{...options,keywords:'первая съемка'});
  assert.equal(picks.length,1);assert.equal(picks[0].start,0);
  assert.match(picks[0].reason,/первая съемка/);
  assert.deepEqual(speechMoments(rows,{...options,keywords:'первая съемка',length:3000}),[]);
});

import {phrase,aligned} from '../web/words.js';
test('Whisper offsets, clip trims and weighted SRT fallback',()=>{
  const q={start:700,end:3600,text:'Мой первый ролик уже готов',beats:[800,1300,2200,2830,3100]};
  assert.deepEqual(normalizeTrack([q],3600),[q]);
  assert.equal(phrase(q,799),null);
  assert.deepEqual(phrase(q,1300),{words:['Мой','первый','ролик','уже'],hot:1});
  assert.deepEqual(phrase(q,2830,true),{words:['уже'],hot:0});
  assert.deepEqual(phrase(q,3250),{words:['готов'],hot:0});
  assert.equal(phrase(q,3600),null);
  const edit={...q,text:'я иду',start:100,end:2100};
  assert.ok(!aligned(edit));
  assert.equal(phrase(edit,765).hot,0);
  assert.equal(phrase(edit,766).hot,1);
});
