import {speakerControls,turnButtons} from './analysis.js';
import {aligned,paintWords} from './words.js';
import {followControls} from './follow.js';
import {createPanel} from './panel.js';
import {cueIndex,normalizeTrack} from './moments.js';
import {clamp,clock,parseTime,intervals,captions,split,crop,validMotion} from './core.js';

const $ = id => document.getElementById(id);
const player=$('player'), screen=$('screen'), track=$('track'), modal=$('modal');
const icons={
  spark:'M10 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z M19 2v5m-2.5-2.5h5 M19 16v5m-2.5-2.5h5',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6',
  folder:'M3 19V5h6l2 3h10v11z M3 11h18', file:'M5 3h10l4 4v14H5z M14 3v6h5 M9 13h6m-6 4h6',
  link:'M9 15l6-6 M8 10l-2 2c-6 6 0 12 6 6l2-2 M16 14l2-2c6-6 0-12-6-6l-2 2',
  undo:'M9 5l-6 6 6 6 M3 11h12q6 0 6 8',redo:'M15 5l6 6-6 6 M21 11H9q-6 0-6 8',
  save:'M4 3h13l4 4v14H4z M8 3v6h8V3 M8 21v-8h8v8',upload:'M4 15v5h16v-5 M12 16V3m-6 6 6-6 6 6',
  power:'M12 2v10 M6 6a9 9 0 1 0 12 0', plus:'M12 4v16 M4 12h16',minus:'M4 12h16',
  split:'M3 5h6v14H3z M15 5h6v14h-6z M12 2v20',list:'M3 6h2m4 0h12 M3 12h2m4 0h12 M3 18h2m4 0h12',
  sound:'M3 9h5l5-4v14l-5-4H3z M16 9q3 3 0 6 M19 6q6 6 0 12',silent:'M3 9h5l5-4v14l-5-4H3z M17 10l5 5m0-5-5 5',
  prev:'M6 5v14 M18 5 9 12l9 7z',next:'M18 5v14 M6 5l9 7-9 7z',play:'M6 4l13 8-13 8z',pause:'M6 4h3v16H6z M15 4h3v16h-3z',
  repeat:'M3 11V7h16l-3-3m3 3-3 3 M21 13v4H5l3 3m-3-3 3-3',copy:'M9 9h12v12H9z M15 6V3H3v12h3',
  trash:'M3 6h18 M9 6V3h6v3 M6 6l1 15h10l1-15 M10 10v7m4-7v7',
  wave:'M3 10v4m4-9v14m5-17v20m5-16v12m4-9v6',close:'M5 5l14 14m0-14L5 19',
  focus:'M8 3H3v5m13-5h5v5M3 16v5h5m8 0h5v-5M8 8v8m8-8v8',history:'M4 10a9 9 0 1 1 2 8 M4 4v6h6 M12 7v5l4 2'
};
function icon(el,id){
  const label=el.textContent;
  el.innerHTML='<svg viewBox="0 0 24 24" fill="'+(['play','pause'].includes(id)?'currentColor':'none')+'" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+icons[id]+'"/></svg>';
  el.append(label);
  if(!label) {el.classList.add('icon');el.setAttribute('aria-label',el.title);}
}
document.querySelectorAll('[data-icon]').forEach(x=>icon(x,x.dataset.icon));

let source, clips=[], index=0, seq=0, view='raw', time=0, offset=0, proxy=false, wave, analyzing;
let lo=0, span=0, loop=false, loading=false, playing=false, autoPlay=false;
let history=[], future=[], saveTimer, toastTimer, task, exporting=false, pending=null, lastBatch, latest;
let dirty=false, sessionChain=Promise.resolve();
const active=()=>clips[index];
const total=list=>list.reduce((t,c)=>t+c.end-c.start,0);
const selected=()=>clips.filter(c=>c.selected);
const error=e=>{const message=e.message||String(e); if(modal.open){$('error').hidden=false;$('error').textContent=message;}else notify(message);};
function notify(message){
  clearTimeout(toastTimer); $('toast').textContent=message; $('toast').hidden=false;
  toastTimer=setTimeout(()=>$('toast').hidden=true,4200);
}
function click(id,fn){$(id).onclick=async e=>{try{await fn(e);}catch(e){error(e);}};}
async function api(route,body={}){
  const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  if(!r.ok) throw Error('Нет связи с приложением. Запустите ReelForge заново.');
  const result=await r.json();
  if(result.error)throw Error(result.error);
  return result.data;
}
function dialog(id,title,action,submit){
  for(const s of document.querySelectorAll('.modalBody>section')) s.hidden=s.id!==id+'Pane';
  $('error').hidden=true; $('modalTitle').textContent=title;
  $('confirm').hidden=!action; $('confirm').disabled=false; $('confirm').textContent=action||'';
  task=submit;
  if(!modal.open)modal.showModal();
}
click('close',()=>modal.close());
click('confirm',async()=>{
  $('confirm').disabled=true; $('error').hidden=true;
  const fn=task;
  try {await fn();if(task===fn)modal.close();} finally {$('confirm').disabled=false;}
});
modal.addEventListener('keydown',e=>{if(e.key==='Enter'&& e.target.tagName==='INPUT' && !$('confirm').hidden)e.preventDefault(),$('confirm').click();});
let transcript=[], lookup=cueIndex([]), speechSeen='', previewEnd=null;
const cuesFor=c=>c.follow?lookup(c.start,c.end):c.cues;
function install(rows,applyAll=false,job=speechSeen) {
  const validated=normalizeTrack(rows,source.duration);
  checkpoint();transcript=validated;speechSeen=job;lookup=cueIndex(transcript);
  for(const c of clips)if(applyAll || (c.follow!==false&&!c.cues.length)){
    c.follow=true;c.cues=[];
  }
  panel.refresh();inspector();changed();
}
function stopPreview() {
  pause();previewEnd=null;$('backToPicks').hidden=true;
}
function preview(q){
  pause();previewEnd=q.end;loop=false;$('loop').classList.remove('active');
  setView('raw');seek(q.start);$('backToPicks').hidden=false;setPlaying();
}
const panel=createPanel({$,api,dialog,seg,icon,click,error,notify,source:()=>source,
  track:()=>transcript,seen:()=>speechSeen,install,preview,stopPreview,getWave,addSet,
  edit(id,text){
    checkpoint();
    transcript=transcript.slice();transcript[id]={...transcript[id],text,beats:undefined};
    lookup=cueIndex(transcript);changed();
  }
});
click('backToPicks',()=>panel.open());
followControls({$,api,dialog,click,notify,error,source:()=>source,active,stopPreview,
  apply(motion){
    checkpoint();active().motion=motion;delete active().turns;
    if(motion.length){seek(active().start);setView('reel');}
    inspector();changed();
  }
});
speakerControls({$,api,dialog,click,notify,source:()=>source,active,selected,stopPreview,
  apply(items){
    checkpoint();
    for(const {c,motion,turns} of items)Object.assign(c,{motion,turns,mode:'crop'});
    choose(clips.indexOf(items[0].c));setView('reel');
  }
});
// Reuse the immutable source track across undo steps, including long transcripts.
function snapshot(){return {layout:JSON.stringify({clips,index}),transcript};}
function project(){
  return {version:2,transcript,speechSeen,duration:source.duration,name:source.name,clips,index,height:$('height').value,
    encoder:$('encoder').value,quality:$('quality').value,workers:$('workers').value};
}
function autosave(){
  clearTimeout(saveTimer);
  if(!source || !dirty)return sessionChain;
  dirty=false;
  const data={source:source.id,project:structuredClone(project())};
  sessionChain=sessionChain.then(()=>api('save',data)).catch(()=>notify('Не удалось сохранить сеанс. Скачайте проект вручную.'));
  return sessionChain;
}
function changed(){
  dirty=true; clearTimeout(saveTimer); saveTimer=setTimeout(autosave,550);
  $('undo').disabled=!history.length; $('redo').disabled=!future.length;
  draw();timeline();
}
function checkpoint(){
  const s=snapshot();
  const last=history.at(-1);
  if(last?.layout!==s.layout||last.transcript!==transcript)history.push(s);
  let cost=0, unique=new Set();
  for(let i=history.length-1;i>=0;i--){
    const entry=history[i];
    cost+=entry.layout.length;
    if(!unique.has(entry.transcript)){
      unique.add(entry.transcript);
      cost+=entry.transcript.length*100;
    }
    if(i<history.length-1&&(cost>12000000||history.length-i>50)){history.splice(0,i+1);break;}
  }
  future=[];
}
function restore(from,to){
  if(!from.length)return;
  to.push(snapshot());
  const previous=from.pop();
  ({clips,index}=JSON.parse(previous.layout));
  transcript=previous.transcript;
  lookup=cueIndex(transcript);panel.refresh();
  choose(index);
}
click('undo',()=>restore(history,future));
click('redo',()=>restore(future,history));
window.addEventListener('pagehide',()=>{if(dirty && source)fetch('save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({source:source.id,project:project()}),keepalive:true}).catch(()=>{});});
click('project',async()=>{
  await autosave();
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([JSON.stringify(project(),null,2)],{type:'application/json'}));
  a.download=source.name.replace(/\.[^.]+$/,'')+'.reels.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
});
click('quit',async()=>{
  await autosave();await api('quit');player.pause();dirty=false;
  document.body.replaceChildren();const p=document.createElement('p');p.style.margin='48px';
  p.textContent='ReelForge закрыт. Эту вкладку можно закрыть.';document.body.append(p);
});

function newClip(start,end,base={},name){
  const id=++seq;
  return {id,name:name||'Клип '+String(id).padStart(2,'0'),start,end,mode:base.mode||'crop',x:base.x??.5,y:base.y??.5,
    zoom:base.zoom??1,pan:base.pan??null,title:'',caption:'',mute:base.mute||false,selected:true,
    subtitles:base.subtitles||'highlight',
    follow:transcript.length?true:undefined,
    cues:transcript.length?[]:(base.cues||[]).filter(q=>q.start<end&&q.end>start)};
}
function importProject(p,duration){
  if(!Array.isArray(p?.clips)||!p.clips.length||p.clips.length>10000) throw Error('Проверьте файл проекта');
  if(p.duration && Math.abs(p.duration-duration)>200)throw Error('Длительность исходника не совпадает с проектом.');
  const ids=new Set();
  return p.clips.map(c=>{
    if(!Number.isSafeInteger(c.id)||c.id<1||ids.has(c.id)||!Number.isInteger(c.start)||!Number.isInteger(c.end)||
      c.start<0||c.end>duration||c.end-c.start<100 || !['crop','black','blur'].includes(c.mode) ||
      !validMotion(c.motion,duration)||![c.x,c.y,c.pan??0].every(n=>Number.isFinite(n)&&n>=0&&n<=1)||!Number.isFinite(c.zoom)||c.zoom<1||c.zoom>3 ||
      ![c.title,c.name,c.caption].every(x=>typeof x==='string')||typeof c.mute!=='boolean'||!Array.isArray(c.cues)||
      c.cues.some(q=>!Number.isSafeInteger(q.start)||q.start<0||!Number.isSafeInteger(q.end)||q.end<=q.start||typeof q.text!=='string'))
      throw Error('Ошибка параметров клипа в проекте');
    ids.add(c.id);
    if(c.subtitles&&!['highlight','single','plain','off'].includes(c.subtitles))throw Error('Неизвестный стиль');
    return {...c,subtitles:c.subtitles||'plain',selected:c.selected!==false};
  });
}
async function openFile(path,p=null,existing=null){
  if(!path.trim())throw Error('Выберите исходное видео');
  if(exporting)throw Error('Сначала завершите экспорт');
  if(p) importProject(p,p.duration || Number.MAX_SAFE_INTEGER);
  const rows=normalizeTrack(p?.transcript??[],p?.duration||Number.MAX_SAFE_INTEGER);
  await autosave();
  $('confirm').textContent='Открываю…';
  let s;
  try {s=existing||await api('open',{path:path.trim(),expected:p?.duration||Math.max(0,...(p?.clips||[]).map(c=>c.end)),exact:!!p?.duration});}
  finally {$('confirm').textContent='Открыть';}
  const entries=p?importProject(p,s.duration):null;
  player.pause(); source=s; wave=analyzing=null; seq=0; span=s.duration; lo=time=offset=0;
  history=[];future=[]; autoPlay=playing=loop=false;
  stopPreview();transcript=rows;lookup=cueIndex(rows);
  speechSeen=typeof p?.speechSeen==='string'?p.speechSeen:'';
  clips=entries||[newClip(0,Math.min(30000,s.duration))];
  seq=Math.max(...clips.map(c=>c.id));index=Number.isInteger(p?.index)?clamp(p.index,0,clips.length-1):0;
  $('filename').textContent=s.name; $('duration').textContent='/ '+clock(s.duration,false);
  $('meta').textContent=s.width+' × '+s.height+'  ·  '+ (+s.fps.toFixed(2))+' к/с  ·  '+clock(s.duration,false);
  $('folder').value=s.folder;
  for(const id of ['height','quality','encoder','workers']){
    if(p && [...$(id).options].some(o=>o.value===String(p[id])))$(id).value=p[id];
  }
  $('wave').disabled=!s.audio;$('wave').classList.remove('active');$('pauses').disabled=!s.audio;
  $('pauses').checked=false; $('loop').classList.remove('active');
  $('proxy').disabled=s.remote;
  latest=lastBatch=null; document.body.classList.add('editing');
  setView('raw'); showList();inspector();
  proxy=s.remote||!['h264','vp9','vp8','av1'].includes(s.codec);
  loadPlayer(active().start); changed();pending=null;modal.close();panel.reset();
}
function sourceDialog(p=null){
  pending=p;$('path').value='';
  $('prompt').textContent=p?'Выберите исходник проекта «'+(p.name||'Видео')+'».':'Полный путь к файлу или прямая ссылка HTTP(S), включая временную ссылку S3.';
  dialog('source',p?'Исходник проекта':'Открыть видео','Открыть',()=>openFile($('path').value,p));
  $('path').focus();
}
click('pick',async()=>{const path=await api('pick');if(path){$('path').value=path;await openFile(path,pending);}});
click('link',()=>sourceDialog());click('replace',()=>sourceDialog());
click('open',async()=>{sourceDialog();$('pick').click();});
click('load',()=>$('json').click());
$('json').onchange=async e=>{try{const p=JSON.parse(await e.target.files[0].text());sourceDialog(p);}catch{error(Error('Невозможно прочитать проект JSON'));}e.target.value='';};
Promise.all([api('session'),api('active')]).then(async ([data,state])=>{
  if(!data?.project)return;
  if(state?.source && data.project.duration===state.source.duration && data.name===state.source.name){
    await openFile('current',data.project,state.source);
    const st=await api('status');
    if(st.items.length){latest=st;$('last').hidden=false;}
    if(st.running){exporting=true;queueDialog();poll();}
    return;
  }
  $('resume').hidden=false; $('resume').append('Продолжить · '+data.name);
  click('resume',async()=>{sourceDialog(data.project);if(data.path){$('path').value=data.path;await openFile(data.path,data.project);}});
}).catch(()=>{});

function updateTotals(){
  const items=selected();
  $('count').textContent=clips.length;
  $('total').textContent=items.length+' · '+clock(total(items),false);
  $('selectAll').textContent=items.length===clips.length?'Снять все':'Выбрать все';
  $('export').disabled=!items.length&&!exporting;
}
function showList(scroll=false){
  const frag=document.createDocumentFragment();
  clips.forEach((c,i)=>{
    const row=document.createElement('div');row.className='clip'+(index===i?' selected':'');
    const n=document.createElement('span');n.className='num';n.textContent=String(i+1).padStart(2,'0');
    const body=document.createElement('div');body.className='truncate';
    const name=document.createElement('strong');name.textContent=c.name||'Без названия';
    const range=document.createElement('small');range.textContent=clock(c.start,false)+' – '+clock(c.end,false);
    row.title=c.name+' · '+clock(c.start)+' – '+clock(c.end);
    const check=document.createElement('input');check.type='checkbox';check.checked=c.selected;check.title='Включить в экспорт';
    check.onclick=e=>{e.stopPropagation();checkpoint();c.selected=check.checked;updateTotals();changed();};
    row.onclick=()=>choose(i);
    body.append(name,range);row.append(n,body,check);frag.append(row);
  });
  $('list').replaceChildren(frag);
  if(scroll)$('list').children[index]?.scrollIntoView({block:'nearest'});
  updateTotals();
}
function seg(id,value){for(const b of $(id).children)b.classList.toggle('active',value===b.dataset.val);}
function inspector(){
  const c=active();
  for(const k of ['name','title','caption','x','y','zoom'])$(k).value=c[k];
  $('mute').checked=c.mute;$('mute').disabled=!source.audio;
  $('move').checked=c.pan!==null; $('pan').value=c.pan??c.x;
  $('start').value=clock(c.start);$('end').value=clock(c.end);
  $('delete').disabled=clips.length===1;
  const cues=cuesFor(c),n=cues.length;
  $('subtitleMode').value=c.subtitles;
  $('wordHint').hidden=!n||c.subtitles==='plain'||c.subtitles==='off';
  $('wordHint').textContent=cues.every(aligned)?'Время слов взято из расшифровки.':'Для реплик без меток время слов рассчитано приблизительно.';
  $('clearSubs').hidden=!n&&!c.follow;
  $('subs').textContent=n||c.follow?'Субтитры · '+n:'Субтитры SRT / VTT';
  turnButtons($('turns'),c,t=>{pause();setView('reel');seek(t);});
  seg('modes',c.mode); framing();
}
function framing(){
  const c=active();
  $('framing').hidden=c.mode!=='crop';
  $('zoomVal').textContent=Math.round(c.zoom*100)+'%';
  $('xVal').textContent=Math.round(c.x*100)+'%';
  const tracked=!!c.motion?.length;
  $('follow').hidden=source.width<source.height;
  $('speaker').disabled=!source.audio||source.width<source.height;
  $('speaker').title=$('speaker').disabled?'Нужно горизонтальное видео со звуком':'Автоматически выбрать говорящего';
  $('unfollow').hidden=$('focusDetails').hidden=!tracked;
  $('focusDetails').textContent=tracked?(c.turns?.length?'По говорящему · планов '+c.turns.length:'Ведение включено · точек '+c.motion.length):'';
  $('x').disabled=$('move').disabled=tracked;
  $('apply').disabled=tracked&&c.mode==='crop';
  if(tracked)$('xVal').textContent='Авто';
  $('endPan').hidden=tracked||c.pan===null;
  $('vertical').hidden=c.zoom===1&&source.width/source.height>=9/16;
}
function choose(i){
  stopPreview(); index=i;showList(true);inspector(); seek(active().start); changed();
}
function append(c){
  if(clips.length>=10000)return notify('Максимум 10 000 клипов');
  checkpoint();clips.push(c);choose(clips.length-1);
}
click('new',()=>{
  const start=Math.min(time,source.duration-100);
  append(newClip(start,Math.min(source.duration,start+30000),active()));
});
click('duplicate',()=>{const c=structuredClone(active());c.id=++seq;c.name=c.name.slice(0,140)+' · копия';c.selected=true;append(c);});
click('delete',()=>{checkpoint();clips.splice(index,1);choose(Math.min(index,clips.length-1));});
click('selectAll',()=>{checkpoint();const val=selected().length!==clips.length;clips.forEach(c=>c.selected=val);showList();changed();});
for(const k of ['name','caption','title','x','y','zoom','pan']){
  const input=$(k);
  input.addEventListener('focus',checkpoint);
  input.addEventListener('pointerdown',checkpoint);
  input.oninput=()=>{active()[k]=input.type==='range'?Number(input.value):input.value;
    if(k==='name')showList();framing();changed();};
}
for(const k of ['move','mute'])$(k).onchange=()=>{
  checkpoint();if(k==='mute')active().mute=$('mute').checked;else active().pan=$('move').checked?active().x:null;
  inspector();changed();
};
for(const b of $('modes').children)b.onclick=()=>{checkpoint();active().mode=b.dataset.val;inspector();changed();};
click('apply',()=>{
  checkpoint();
  for(const c of clips){
    for(const k of ['mode','x','y','zoom','pan'])c[k]=active()[k];
    if(active().mode==='crop'){c.motion=[];delete c.turns;}
  }
  changed();notify('Кадр применён ко всем клипам');
});
function bound(key,value){
  const c=active();
  if(value<0||value>source.duration||(key==='start'?c.end-value:value-c.start)<100){
    inspector(); notify('Границы за пределами видео или клип короче 0,1 с');return;
  }
  checkpoint();c[key]=value;showList();inspector();seek(value);changed();
}
for(const k of ['start','end']){
  $(k).onchange=e=>{try{bound(k,parseTime(e.target.value));}catch(e){error(e);inspector();}};
  $(k).onkeydown=e=>{if(e.key==='Enter')e.target.blur();};
}
click('setStart',()=>{
  if(time>active().end-100 && time<=source.duration-100) {
    checkpoint();active().start=time;active().end=Math.min(source.duration,time+30000);
    inspector();showList();changed();return;
  }
  bound('start',time);
});
click('setEnd',()=>bound('end',time));

function pause(){
  playing=autoPlay=false;player.pause();icon($('play'),'play');
}
function setPlaying(){
  if(loading || player.readyState<1){autoPlay=true;return;}
  autoPlay=false;playing=true;icon($('play'),'pause');
  player.play().catch(e=>{if(e.name!=='AbortError'){pause();error(e);}});
}
function loadPlayer(t){
  autoPlay=playing;player.pause();time=t;loading=true;
  $('loading').textContent=proxy?'Готовлю фрагмент для просмотра…':'Загрузка видео…';
  $('loading').hidden=false;
  $('proxy').classList.toggle('active',proxy);
  offset=proxy?Math.floor(Math.min(t,source.duration-1)/45000)*45000:0;
  player.src='media/'+source.id+'/'+(proxy?offset:'raw');
  player.playbackRate=Number($('speed').value);
  timeline();
}
player.onloadedmetadata=()=>{
  player.currentTime=clamp((time-offset)/1000,0,player.duration);
  player.playbackRate=Number($('speed').value);
};
player.onloadeddata=()=>{
  loading=false;
  if(Math.abs(player.currentTime*1000+offset-time)>90)player.currentTime=Math.max(0,(time-offset)/1000);
  $('loading').hidden=true;
  draw(); if(autoPlay)setPlaying();
};
player.onseeked=()=>{draw();timeline();};
player.onended=()=>{
  if(proxy && offset+45000<source.duration){loadPlayer(offset+45000);return;}
  if(previewEnd!==null)return panel.open();
  if(loop){seek(active().start);setPlaying();}else{pause();time=source.duration;timeline();}
};
player.onerror=()=>{
  if(!source)return;
  if(!proxy){proxy=true;loadPlayer(time);return;}
  pause();loading=false;
  $('loading').hidden=false;$('loading').textContent='Ошибка просмотра. Проверьте файл или ссылку и откройте заново.';
};
function seek(t,scroll=true){
  time=clamp(Math.round(t),0,source.duration);
  if(scroll && (time<lo || time>lo+span))lo=clamp(time-.2*span,0,source.duration-span);
  if(proxy && (time<offset || (time>=offset+45000 && offset+45000<source.duration)))loadPlayer(time);
  else if(player.readyState>=1)player.currentTime=(time-offset)/1000;
  timeline();draw();
}
click('proxy',()=>{proxy=!proxy;loadPlayer(time);});
click('play',()=>{
  if(playing||autoPlay)return pause();
  if(loop && (time<active().start||time>=active().end))seek(active().start);
  else if(time>=source.duration)seek(0);
  setPlaying();
});
click('loop',()=>{loop=!loop;$('loop').classList.toggle('active',loop);if(loop){seek(active().start);setPlaying();}});
click('sound',()=>{player.muted=!player.muted;icon($('sound'),player.muted?'silent':'sound');});
$('speed').onchange=()=>player.playbackRate=Number($('speed').value);
function frame(sign){pause();seek(time+sign*1000/source.fps);}
click('prev',()=>frame(-1));click('next',()=>frame(1));
function setView(value){view=value;seg('views',value);draw();}
for(const b of $('views').children)b.onclick=()=>setView(b.dataset.val);
function frameTick(){
  if(source && playing && !loading && !player.seeking){
    time=clamp(Math.round(player.currentTime*1000)+offset,0,source.duration);
    if(previewEnd!==null&&time>=previewEnd){
      if(modal.open)stopPreview();else panel.open();
    }else if(loop&&time>=active().end)seek(active().start);
    if(time>lo+span||time<lo)lo=clamp(time,0,source.duration-span);
    draw();timeline();
  }
  requestAnimationFrame(frameTick);
}
frameTick();
function textOverlay(ctx,value,top,size){
  if(!value)return;
  const lines=[];
  ctx.font='bold '+size+'px Arial';ctx.textAlign='center';ctx.textBaseline='top';
  ctx.lineWidth=9;ctx.lineJoin='round';ctx.strokeStyle='#101010';ctx.fillStyle='white';
  for(const row of value.split('\n')){
    let line='';
    for(const word of row.split(' ')){
      if(line && ctx.measureText(line+' '+word).width>945){lines.push(line);line='';}
      line+=(line?' ':'')+word;
    }
    lines.push(line);
  }
  lines.forEach((s,i)=>{
    const y=top?175+i*size*1.14:1610-(lines.length-i)*size*1.14;
    ctx.strokeText(s,540,y,950);ctx.fillText(s,540,y,950);
  });
}
function draw(){
  if(!source||!active()||!document.body.classList.contains('editing'))return;
  const w=source.width,h=source.height,c=active(),raw=view==='raw',ratio=raw?w/h:9/16;
  const box=$('stage').getBoundingClientRect();
  const width=Math.max(1,Math.floor(Math.min(box.width,box.height*ratio))),height=Math.max(1,Math.floor(width/ratio));
  const dpr=Math.min(window.devicePixelRatio||1,2);
  if(screen.width!==Math.round(width*dpr)||screen.height!==Math.round(height*dpr)){
    screen.width=Math.round(width*dpr);screen.height=Math.round(height*dpr);
    screen.style.width=width+'px';screen.style.height=height+'px';
  }
  const ctx=screen.getContext('2d',{alpha:false});
  if(player.readyState<2||loading)return;
  ctx.setTransform(screen.width/(raw?w:1080),0,0,screen.height/(raw?h:1920),0,0);
  const r=crop(w,h,c,time),vx=player.videoWidth/w,vy=player.videoHeight/h;
  if(raw){
    ctx.drawImage(player,0,0,w,h);
    if(c.mode==='crop'){
      ctx.fillStyle='rgba(6,7,12,.61)';
      ctx.beginPath();ctx.rect(0,0,w,h);ctx.rect(r.x,r.y,r.w,r.h);ctx.fill('evenodd');
      ctx.strokeStyle='#fff';ctx.lineWidth=1.5*w/width;ctx.strokeRect(r.x,r.y,r.w,r.h);
      ctx.strokeStyle='rgba(255,255,255,.32)';ctx.lineWidth=.8*w/width;
      for(let f of [1/3,2/3]){
        ctx.beginPath();ctx.moveTo(r.x+r.w*f,r.y);ctx.lineTo(r.x+r.w*f,r.y+r.h);
        ctx.moveTo(r.x,r.y+r.h*f);ctx.lineTo(r.x+r.w,r.y+r.h*f);ctx.stroke();
      }
    }
  }else{
    ctx.fillStyle='black';ctx.fillRect(0,0,1080,1920);
    if(c.mode==='crop')ctx.drawImage(player,r.x*vx,r.y*vy,r.w*vx,r.h*vy,0,0,1080,1920);
    else{
      if(c.mode==='blur'){
        ctx.save();ctx.filter='blur('+Math.max(3,screen.height*.027)+'px) brightness(75%)';
        const k=Math.max(1080/w,1920/h)*1.15;ctx.drawImage(player,(1080-w*k)/2,(1920-h*k)/2,w*k,h*k);ctx.restore();
      }
      const k=Math.min(1080/w,1920/h);ctx.drawImage(player,(1080-w*k)/2,(1920-h*k)/2,w*k,h*k);
    }
    textOverlay(ctx,c.title,true,71);
    const subs=c.subtitles==='off'?[]:c.follow?lookup(time,time+1):c.cues.filter(q=>q.start<=time&&time<q.end);
    if(c.subtitles==='plain')textOverlay(ctx,[...subs.map(q=>q.text),c.caption].filter(Boolean).join('\n'),false,60);
    else{
      textOverlay(ctx,c.caption,false,60);
      paintWords(ctx,subs,time,c.subtitles,c.caption);
    }
  }
}
let drag=null;
screen.onpointerdown=e=>{
  if(active().mode!=='crop')return;
  if(active().motion?.length)return notify('Для ручного смещения выключите ведение объекта.');
  pause();checkpoint();screen.setPointerCapture(e.pointerId);
  const c=active(),r=crop(source.width,source.height,c,time);
  drag={x:e.clientX,y:e.clientY,a:c.x,b:c.y,end:c.pan,dx:(source.width-r.w)/source.width*screen.clientWidth,
    dy:(source.height-r.h)/source.height*screen.clientHeight,dir:view==='raw'?1:-1};
};
screen.onpointermove=e=>{
  if(!drag)return;
  const d=drag,c=active();
  const delta=d.dx>0?d.dir*(e.clientX-d.x)/d.dx:0;
  c.x=clamp(d.a+delta,0,1);if(d.end!==null)c.pan=clamp(d.end+delta,0,1);
  if(d.dy>0)c.y=clamp(d.b+d.dir*(e.clientY-d.y)/d.dy,0,1);
  inspector();changed();
};
screen.onlostpointercapture=()=>drag=null;

let ruler=null;
function timeline(){
  if(!source||!active()||!span)return;
  const w=track.clientWidth,h=track.clientHeight;
  if(!w||!h)return;
  const dpr=Math.min(devicePixelRatio,2), c=active(), x=t=>w*(t-lo)/span;
  $('time').textContent=clock(time);
  $('playhead').style.transform='translateX('+clamp(x(time),1,w-1)+'px)';
  // Scrubbing and playback move a separate playhead. Rebuild the static
  // waveform, labels and interval bars only when their inputs change.
  if(ruler&&ruler.lo===lo&&ruler.span===span&&ruler.w===w&&ruler.h===h&&ruler.dpr===dpr&&
    ruler.wave===wave&&ruler.clips===clips&&ruler.count===clips.length&&
    ruler.c===c&&ruler.start===c.start&&ruler.end===c.end)return;
  ruler={lo,span,w,h,dpr,wave,clips,count:clips.length,c,start:c.start,end:c.end};
  $('scroll').max=source.duration-span;
  $('scroll').value=lo;$('scroll').disabled=span>=source.duration;
  if(track.width!==Math.round(w*dpr)||track.height!==Math.round(h*dpr)){
    track.width=Math.round(w*dpr);track.height=Math.round(h*dpr);
  }
  const g=track.getContext('2d');
  g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  const tick=[100,200,500,1000,2000,5000,10000,15000,30000,60000,120000,300000,600000,1800000,3600000,7200000,21600000,86400000].find(n=>n*w/span>76)||86400000;
  g.font='11px monospace';
  for(let t=Math.ceil(lo/tick)*tick;t<=lo+span;t+=tick){
    g.fillStyle='#9599a6';g.fillText(clock(t,tick<1000),x(t)+2,12);
    g.fillStyle='#383941';g.fillRect(x(t),17,1,h-20);
  }
  g.fillStyle='#23252c';g.fillRect(0,22,w,h-36);
  const a=x(c.start),b=x(c.end);
  g.fillStyle='#583e36';g.fillRect(a,22,b-a,h-36);
  if(wave){
    const mid=(h+8)/2;
    g.fillStyle='#c9c4c6';
    for(let i=0;i<w;i+=3){
      const start=Math.floor((lo+span*i/w)/100),end=Math.ceil((lo+span*(i+3)/w)/100);
      let v=0;
      for(let k=start;k<end;k++)v=Math.max(v,wave[k]||0);
      const size=Math.max(1,v/255*(h-42));g.fillRect(i,mid-size/2,1.8,size);
    }
  }
  g.fillStyle='#ff976b';g.lineWidth=1.5;g.strokeStyle=g.fillStyle;
  g.strokeRect(a,22,b-a,h-36);
  for(const edge of [a,b])g.fillRect(clamp(edge,0,w)-((edge>w-4)?7:edge<4?0:3.5),22,edge<0||edge>w?0:7,h-36);
  g.fillStyle='#676d7d';
  for(const other of clips)if(other!==c&&other.start<lo+span&&other.end>lo)g.fillRect(x(other.start),h-8,Math.max(1,x(other.end)-x(other.start)-2),4);
  g.fillStyle='#ff976b';g.fillRect(a,h-8,Math.max(b-a,2),4);
}
let edge=null;
function pointer(e){return clamp(Math.round(lo+span*(e.clientX-track.getBoundingClientRect().left)/track.clientWidth),0,source.duration);}
function near(t){
  const c=active(),a=Math.abs(t-c.start),b=Math.abs(t-c.end);
  return Math.min(a,b)<Math.min(10*span/track.clientWidth,(c.end-c.start)/3)?(a<=b?'start':'end'):'seek';
}
track.onpointerdown=e=>{
  pause();track.setPointerCapture(e.pointerId);edge=near(pointer(e));
  if(edge!=='seek')checkpoint();track.onpointermove(e);
};
track.onpointermove=e=>{
  const t=pointer(e);
  if(!edge){track.style.cursor=near(t)==='seek'?'crosshair':'ew-resize';return;}
  const c=active();
  if(edge!=='seek'){
    c[edge]=edge==='start'?Math.min(c.end-100,t):Math.max(c.start+100,t);
    $(edge).value=clock(c[edge]);changed();
  }
  seek(edge==='seek'?t:c[edge],false);
};
track.onlostpointercapture=()=>{if(edge!=='seek'){showList();inspector();}edge=null;};
function zoom(size,center=time){
  span=Math.round(clamp(size,Math.min(1000,source.duration),source.duration));
  lo=clamp(Math.round(center-span/2),0,source.duration-span);timeline();
}
click('fit',()=>zoom(source.duration));click('minus',()=>zoom(span*2));click('plus',()=>zoom(span/2));
click('focus',()=>zoom((active().end-active().start)*1.4,(active().end+active().start)/2));
$('scroll').oninput=e=>{lo=Number(e.target.value);timeline();};
track.onwheel=e=>{e.preventDefault();zoom(span*(e.deltaY>0?1.4:1/1.4),pointer(e));};
new ResizeObserver(()=>{draw();timeline();}).observe($('stage'));

async function getWave(){
  if(wave)return wave;
  if(analyzing)return analyzing;
  const s=source;
  $('wave').disabled=true;notify('Читаю звуковую дорожку. Можно продолжать монтаж.');
  analyzing=api('wave',{source:s.id}).then(values=>{
    if(source!==s)throw Error('Источник уже изменился');
    wave=values;$('wave').classList.add('active');timeline();return wave;
  }).finally(()=>{if(source===s){analyzing=null;$('wave').disabled=false;}});
  return analyzing;
}
click('wave',getWave);
function parts(){return [source.duration,Math.round(Number($('length').value)*1000),Math.round(Number($('overlap').value)*1000)];}
function estimate(){
  try{
    const n=split(...parts()).length;
    $('estimate').textContent=$('pauses').checked?'Около '+n+' клипов. Границы сдвинутся к ближайшим паузам. Без пауз останется заданный шаг.':
      'Клипов в серии — '+n+'. Последний клип может быть короче.';
  }catch(e){$('estimate').textContent=e.message;}
}
for (const k of ['length','overlap','pauses'])$(k).oninput=estimate;
function addSet(list,keep){
  if((keep?clips.length:0)+list.length>10000)throw Error('Максимум 10 000 клипов.');
  checkpoint();
  const base=active(),old=keep?clips:[];
  clips=old.concat(list.map(r=>newClip(r.start,r.end,base,r.name)));
  choose(old.length);
}
click('auto',()=>{
  estimate(); $('keep').checked=clips.length>1;
  dialog('auto','Автонарезка','Создать клипы',async()=>{
    const args=parts();
    split(...args);
    let sound=null;
    if($('pauses').checked){
      $('confirm').textContent='Ищу паузы…';
      try{sound=await getWave();}finally{if(task===fn)$('confirm').textContent='Создать клипы';}
    }
    if(!modal.open||task!==fn)return;
    addSet(split(...args,sound),$('keep').checked);
  });
  const fn=task;
});
click('import',()=>dialog('import','Таймкоды','Добавить клипы',()=>{
  addSet(intervals($('times').value,source.duration),$('append').checked);
}));
$('subtitleMode').onchange=e=>{
  checkpoint();active().subtitles=e.target.value;inspector();setView('reel');changed();
};
click('copyMode',()=>{
  checkpoint();for(const c of clips)c.subtitles=active().subtitles;
  changed();notify('Стиль субтитров применён ко всей серии');
});
click('subs',()=>$('srt').click());
$('srt').onchange=async e=>{
  try{
    const cues=captions(await e.target.files[0].text());
    $('srtInfo').textContent='Реплик в файле — '+cues.length+'. По умолчанию время отсчитывается от начала исходного видео.';
    dialog('srt','Субтитры','Применить',()=>{
      if($('srtAll').checked&&!$('relative').checked){
        if(panel.busy())throw Error('Сначала завершите распознавание.');
        install(cues,true);setView('reel');return;
      }
      checkpoint();let n=0;
      for(const c of $('srtAll').checked?clips:[active()]){
        const shift=$('relative').checked?c.start:0;
        c.follow=false;
        c.cues=cues.filter(q=>q.start+shift<c.end&&q.end+shift>c.start).map(q=>({...q,start:q.start+shift,end:q.end+shift}));
        n+=c.cues.length;
      }
      inspector();changed();setView('reel');if(!n)notify('Нет реплик в выбранных интервалах.');
    });
  }catch(e){error(e);}
  e.target.value='';
};
click('clearSubs',()=>{checkpoint();active().follow=false;active().cues=[];inspector();changed();});
click('browse',async()=>{const path=await api('pick',{folder:true});if(path)$('folder').value=path;});
function queueDialog(){
  dialog('queue','Экспорт клипов');
  if(latest)renderQueue(latest);
}
function renderQueue(st){
  const count=st.items.length,done=st.items.filter(c=>c.status==='done').length;
  $('progress').textContent=(st.running?'Экспортируется':'Завершено')+' · '+done+' из '+count;
  $('cancel').hidden=!st.running;
  $('retry').hidden=st.running||done===count||!lastBatch;
  $('dest').textContent=st.folder+(st.warning?' · '+st.warning:'');
  const frag=document.createDocumentFragment();
  for(const item of st.items){
    const row=document.createElement('div');row.className='job';
    const details=document.createElement('small');
    details.textContent=({waiting:'В очереди',render:'Обработка '+item.progress+'%',error:'Ошибка',cancel:'Отменён',done:'Готово'})[item.status]+(item.detail?' · '+item.detail:'');
    if(item.status==='error')details.className='error';
    row.append(item.file,details);
    if(item.status==='render'){const p=document.createElement('progress');p.value=item.progress;p.max=100;row.append(p);}
    frag.append(row);
  }
  $('jobs').replaceChildren(frag);
}
async function poll(){
  try{
    latest=await api('status'); exporting=latest.running;
    if(modal.open&&!$('queuePane').hidden)renderQueue(latest);
    if(!exporting){
      const ok=latest.items.filter(c=>c.status==='done').length;
      $('export').lastChild.textContent='Экспорт';updateTotals();
      $('last').hidden=false;
      if(!modal.open)notify('Экспорт завершён. Готово '+ok+' из '+latest.items.length);
      return;
    }
  }catch(e){error(e);}
  setTimeout(poll,650);
}
async function begin(batch){
  await api('export',batch);lastBatch=batch;exporting=true;latest=null;
  $('progress').textContent='Запуск…';$('jobs').replaceChildren();$('dest').textContent='';
  $('retry').hidden=true;$('cancel').hidden=false;$('last').hidden=true;
  $('export').lastChild.textContent='Очередь';queueDialog();poll();
}
click('last',queueDialog);
click('export',()=>{
  if(exporting)return queueDialog();
  stopPreview();const items=structuredClone(selected().map(c=>({...c,follow:false,cues:cuesFor(c)})));
  $('summary').textContent='Клипов — '+items.length+' · '+clock(total(items),false)+' · MP4 / H.264. Для серии будет создана отдельная папка.';
  dialog('export','Экспорт серии','Начать экспорт',async()=>{
    changed();await autosave();
    await begin({source:source.id,clips:items,folder:$('folder').value.trim(),workers:Number($('workers').value),
      height:Number($('height').value),encoder:$('encoder').value,quality:$('quality').value});
  });
});
click('show',()=>api('show'));click('cancel',()=>api('cancel'));
click('retry',()=>begin({...lastBatch,clips:lastBatch.clips.filter((_,i)=>latest.items[i].status!=='done')}));
document.addEventListener('keydown',e=>{
  if(!source || modal.open || ['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)||e.altKey)return;
  if(e.ctrlKey||e.metaKey){
    const id={KeyZ:e.shiftKey?'redo':'undo',KeyY:'redo',KeyS:'project',KeyE:'export'}[e.code];
    if(id){e.preventDefault();$(id).click();}
    return;
  }
  if(e.shiftKey && ['ArrowLeft','ArrowRight'].includes(e.code)){
    e.preventDefault();pause();seek(time+(e.code==='ArrowRight'?5000:-5000));return;
  }
  const action={Space:'play',KeyI:'setStart',KeyO:'setEnd',KeyN:'new',KeyD:'duplicate',Delete:'delete',
    ArrowLeft:'prev',ArrowRight:'next',KeyL:'loop'}[e.code];
  if(action){e.preventDefault();$(action).click();}
});
