import {analyze} from './analysis.js';
import {clock, captions} from './core.js';
import {searchCues, asSrt} from './moments.js';

function element(tag,text='') {
  const node=document.createElement(tag);
  node.textContent=text;
  return node;
}
function checkbox(label,value,change) {
  const box=element('input');
  box.type='checkbox';box.checked=value;box.setAttribute('aria-label',label);
  box.onchange=()=>change(box.checked);
  return box;
}

export function createPanel({$,api,dialog,seg,icon,click,error,notify,source,track,install,
                              seen,edit,getWave,preview,stopPreview,addSet}) {
  const selected=new Set(), pageSize=60;
  let tab='text', page=0, timer, status={}, picks=[], generation=0, query=0;
  const span=q=>clock(q.start)+' — '+clock(q.end);
  function open(next=tab) {
    stopPreview();
    dialog('moments','Моменты и текст');
    switchTab(next);
  }
  function switchTab(next) {
    tab=next;
    seg('momentTab',tab);
    $('transcribe').hidden=tab!=='text';
    $('findPanel').hidden=tab!=='find';
    $('error').hidden=true;
  }
  click('moments',()=>open());
  click('speechBadge',()=>open('text'));
  click('textTab',()=>switchTab('text'));
  click('findTab',()=>switchTab('find'));
  function play(q,label){
    const button=element('button',label);
    button.title='Посмотреть '+span(q);
    icon(button,'play');
    button.onclick=()=>{$('modal').close();preview(q);};
    return button;
  }
  function setStatus(s) {
    status=s;
    const busy=!!s.running;
    $('stopSpeech').hidden=$('speechProgress').hidden=$('speechBadge').hidden=!busy;
    $('lang').disabled=$('recognize').disabled=busy||!source().audio;
    $('importTrack').disabled=$('allSubs').disabled=busy;
    for(const input of $('speechRows').querySelectorAll('textarea'))input.readOnly=busy;
    $('speechProgress').value=s.progress||0;
    $('speechBadge').textContent='Распознавание · '+s.progress+'%';
    let message='Распознавание работает на компьютере. Во время обработки можно продолжать монтаж.';
    if(!s.available)message='Для распознавания нужен комплект speech и процессор с AVX2, FMA, F16C. Можно загрузить субтитры.';
    if(!source().audio)message='В видео нет звука. Можно загрузить субтитры.';
    if(busy)message=(s.phase==='audio'?'Подготовка звука':'Распознавание речи')+' · '+s.progress+'%. Окно можно закрыть.';
    else if(s.phase==='error')message=s.message;
    else if(s.phase==='cancelled')message='Остановлено. Прежняя расшифровка сохранена.';
    else if(track().length)message='Время от начала видео. Можно править текст и создавать клипы по выбранным репликам.';
    $('speechInfo').textContent=message;
  }
  async function check(id) {
    if(id!==generation)return;
    const data={source:source().id};
    try {
      const s=await api('speech/status',data);
      if(id!==generation)return;
      if(s.phase==='done'&&s.job!==seen()){
        const rows=await api('speech/result',{...data,job:s.job});
        if(id!==generation)return;
        install(rows,false,s.job);
        notify('Распознано реплик — '+rows.length);
      }
      setStatus(s);
      if(s.running)timer=setTimeout(()=>check(id),850);
    } catch(e) {
      if(id!==generation)return;
      error(e);timer=setTimeout(()=>check(id),4000);
    }
  }
  click('recognize',async()=>{
    if(track().length&&!confirm('Заменить расшифровку после успешного распознавания?'))return;
    clearTimeout(timer);
    const id=++generation;
    $('error').hidden=true;$('stopSpeech').disabled=true;
    setStatus({running:true,phase:'audio',progress:0});
    try{
      await api('speech/start',{source:source().id,language:$('lang').value});
    } finally {
      $('stopSpeech').disabled=false;
      await check(id);
    }
  });
  click('stopSpeech',async()=>{
    $('stopSpeech').disabled=true;
    try{await api('speech/stop',{source:source().id,job:status.job});}
    finally{$('stopSpeech').disabled=false;}
  });
  click('importTrack',()=>$('wholeSrt').click());
  $('wholeSrt').onchange=async e=>{
    const file=e.target.files[0], s=source();e.target.value='';
    if(!file)return;
    try{
      const rows=captions(await file.text());
      if(s===source()&&!status.running)install(rows);
    }catch(e){error(e);}
  };
  click('downloadTrack',()=>{
    const a=element('a');
    a.href=URL.createObjectURL(new Blob([asSrt(track())],{type:'text/plain;charset=utf-8'}));
    a.download=source().name.replace(/\.[^.]+$/,'')+'.srt';
    a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
  });
  click('allSubs',()=>{install(track(),true);notify('Общая дорожка подключена ко всем клипам');});

  function range(){
    const cues=track();
    if(!selected.size)return null;
    const rows=[...selected].map(i=>cues[i]).sort((a,b)=>a.start-b.start);
    return {start:rows[0].start,end:rows.reduce((end,q)=>Math.max(end,q.end),0),
      name:rows[0].text.replace(/\s+/gu,' ').slice(0,64)};
  }
  function renderRange(){
    const q=range();
    $('rangeInfo').textContent=q?span(q)+' · '+clock(q.end-q.start,false):'Отметьте одну реплику или границы фрагмента';
    $('makeRange').disabled=!q||q.end-q.start<100;
    $('clearRange').hidden=!q;
  }
  function renderRows() {
    $('transcriptTools').hidden=!track().length;
    const list=searchCues(track(),$('findText').value);
    const start=page*pageSize, end=Math.min(list.length,start+pageSize);
    $('cueCount').textContent=list.length?(start+1)+'–'+end+' из '+list.length:'Ничего не найдено';
    $('pageBack').disabled=!page;$('pageNext').disabled=end>=list.length;
    const rows=$('speechRows');
    rows.replaceChildren();
    for(const {q,id} of list.slice(start,end)) {
      const row=element('div');row.className='cue';
      const box=checkbox(span(q),selected.has(id),checked=>{
        if(checked)selected.add(id);else selected.delete(id);
        renderRange();
      });
      const field=element('textarea');
      field.setAttribute('aria-label','Реплика '+(id+1));
      field.maxLength=500;field.rows=2;field.value=q.text;field.readOnly=!!status.running;
      field.onchange=()=>{
        const value=field.value.trim().replace(/\n\s*\n/g,'\n');
        if(value&&track()[id].text!==value){edit(id,value);invalidate();}
        field.value=track()[id].text;
      };
      row.append(box,play(q,clock(q.start,false)),field);rows.append(row);
    }
    rows.scrollTop=0;renderRange();
  }
  $('findText').oninput=()=>{page=0;renderRows();};
  click('pageBack',()=>{page--;renderRows();});
  click('pageNext',()=>{page++;renderRows();});
  click('clearRange',()=>{selected.clear();renderRows();});
  click('makeRange',()=>{addSet([range()],true);$('modal').close();});

  let worker=null, meaning=null;
  function stopSearch(){
    meaning?.abort();meaning=null;
    worker?.terminate();worker=null;$('stopPicks').hidden=true;
  }
  click('stopPicks',invalidate);
  function invalidate() {
    stopSearch();
    query++;picks=[];
    const byText=$('strategy').value!=='audio',semantic=$('strategy').value==='meaning';
    $('topics').placeholder=semantic?'О чём должен быть клип? Можно оставить пустым':'Слова через запятую, необязательно';
    $('topics').hidden=!byText;
    $('candidateList').replaceChildren();$('createTools').hidden=true;
    $('suggest').disabled=byText?!track().length:!source().audio;
    $('momentInfo').textContent=byText?(track().length?
      semantic?'Опишите тему своими словами. Без запроса редактор подберёт разные темы из расшифровки.':
      'Поиск по словам, паузам и границам фраз. Длина клипа может отличаться от цели.':
      'Сначала распознайте речь или загрузите SRT / VTT на вкладке «Расшифровка».'):
      (source().audio?'Поиск участков с меняющейся громкостью. Содержание речи не учитывается.':'У исходника нет звука.');
  }
  for(const id of ['strategy','aim','limit','topics'])$(id).oninput=invalidate;
  function showPicks(){
    const list=$('candidateList');
    list.replaceChildren();
    $('momentInfo').textContent=picks.length?'Найдено — '+picks.length+'. Просмотрите фрагменты и оставьте нужные.':
      'Ничего не найдено. Измените длительность, слова или способ поиска.';
    $('createTools').hidden=!picks.length;
    const update=()=>{
      const count=picks.filter(p=>p.checked).length;
      $('addPicks').textContent='Добавить клипы · '+count;
      $('addPicks').disabled=!count;
    };
    for(const q of picks){
      const row=element('div'), label=element('div');
      row.className='moment';
      label.append(element('strong',span(q)),element('p',q.excerpt),element('small',q.reason));
      q.checked=true;
      row.append(checkbox(span(q),true,value=>{q.checked=value;update();}),label,play(q,clock(q.end-q.start,false)));
      list.append(row);
    }
    list.scrollTop=0;update();
  }
  click('suggest',async()=>{
    const id=++query;
    $('error').hidden=true;$('suggest').disabled=true;
    $('createTools').hidden=true;$('candidateList').replaceChildren();
    const opts={duration:source().duration,length:Math.round(Number($('aim').value)*1000),
      count:Number($('limit').value),keywords:$('topics').value};
    try{
      const args={opts};
      $('stopPicks').hidden=false;
      if($('strategy').value==='meaning'){
        const controller=meaning=new AbortController();
        const rows=track().map(({start,end,text})=>({start,end,text}));
        const request={op:'meaning',query:opts.keywords,length:opts.length,count:opts.count,rows};
        $('momentInfo').textContent='Запускаю локальный поиск…';
        const found=await analyze(api,source().id,request,controller.signal,n=>{
          if(id===query)$('momentInfo').textContent=(n<81?'Анализирую текст':'Сравниваю фрагменты')+' · '+n+'%';
        });
        if(id!==query)return;
        meaning=null;stopSearch();$('suggest').disabled=false;picks=found;showPicks();
        return;
      }
      if($('strategy').value==='audio'){
        $('momentInfo').textContent='Анализ звука…';
        const wave=await getWave();
        if(id!==query)return;
        args.wave=wave;
      }else args.rows=track();
      $('momentInfo').textContent='Подбираю фрагменты…';
      worker=new Worker(new URL('./picker.js',import.meta.url),{type:'module'});
      worker.onerror=()=>{
        if(id===query){invalidate();error(Error('Не удалось запустить поиск. Откройте редактор в актуальном браузере.'));}
      };
      worker.onmessage=({data})=>{
        if(id!==query)return;
        if(data.error){invalidate();error(Error(data.error));return;}
        if(data.picks){
          stopSearch();$('suggest').disabled=false;picks=data.picks;showPicks();
        }else $('momentInfo').textContent='Подбираю фрагменты · '+data.progress+'%';
      };
      worker.postMessage(args);
    }catch(e){if(id===query){invalidate();throw e;}}
  });
  click('addPicks',()=>{
    addSet(picks.filter(q=>q.checked),$('keepOlder').checked);
    $('modal').close();
  });
  function refresh(){
    selected.clear();page=0;$('findText').value='';
    $('strategy').value=track().length||!source().audio?'meaning':'audio';
    renderRows();invalidate();setStatus(status);
  }
  function reset(){
    clearTimeout(timer);tab='text';status={};
    $('topics').value='';$('keepOlder').checked=true;
    refresh();check(++generation);
  }
  return {open,reset,refresh,busy:()=>status.running};
}
