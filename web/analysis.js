import {clock,validMotion} from './core.js';

export async function analyze(api,source,request,signal,progress){
  if(signal.aborted)throw Error('Анализ остановлен');
  const job=await api('analysis/start',{...request,source});
  const data={job,source};
  const stop=()=>api('analysis/stop',data).catch(()=>{});
  if(signal.aborted)await stop();
  signal.addEventListener('abort',stop,{once:true});
  try{
    while(true){
      const state=await api('analysis/status',data);
      if(!state.running){
        if(signal.aborted)throw Error('Анализ остановлен');
        if(state.error)throw Error(state.error);
        return state.result;
      }
      progress(state.progress);
      await new Promise(resolve=>setTimeout(resolve,450));
    }
  }finally{signal.removeEventListener('abort',stop);}
}

export function speakerControls({$,api,dialog,click,notify,source,active,selected,stopPreview,apply}){
  let pending;
  function reset(){
    $('speakerSelect').disabled=false;
    $('runSpeaker').hidden=false;
    $('stopSpeaker').hidden=$('speakerMeter').hidden=true;
  }
  click('speaker',()=>{
    stopPreview();reset();
    $('speakerSelect').value='one';
    $('speakerBatch').disabled=!selected().length;
    $('speakerBatch').textContent='Отмеченные клипы · '+selected().length;
    $('speakerInfo').textContent='Редактор сопоставит звук речи с движением губ и сместит рамку к говорящему. Проверьте результат при смене ракурса и одновременной речи.';
    dialog('speaker','Кадр по говорящему');
  });
  const cancel=()=>{pending?.abort();pending=null;};
  $('modal').addEventListener('close',()=>{if(!$('modal').open)cancel();});
  click('stopSpeaker',()=>{
    cancel();reset();$('speakerInfo').textContent='Остановлено. Прежние рамки сохранены.';
  });
  click('runSpeaker',async()=>{
    $('error').hidden=true;
    const items=$('speakerSelect').value==='one'?[active()]:selected();
    const s=source(), controller=pending=new AbortController();
    const done=[],skipped=[];
    $('speakerSelect').disabled=$('runSpeaker').hidden=true;
    $('stopSpeaker').hidden=$('speakerMeter').hidden=false;
    $('speakerMeter').value=0;
    try{
      for(const [i,c] of items.entries()){
        if(controller.signal.aborted)return;
        $('speakerInfo').textContent='Клип '+(i+1)+' из '+items.length+' · '+c.name;
        const request={op:'speaker',start:c.start,end:c.end};
        try{
          const r=await analyze(api,s.id,request,controller.signal,n=>{
            if(controller.signal.aborted)return;
            $('speakerMeter').value=(100*i+n)/items.length;
            $('speakerInfo').textContent='Клип '+(i+1)+' из '+items.length+' · '+
              (n<26?'Ищу речь':n<97?'Сопоставляю лица со звуком':'Рассчитываю движение')+' · '+n+'%';
          });
          if(!validMotion(r.motion,s.duration)||!r.motion?.length)throw Error('Нет траектории');
          done.push({c,motion:r.motion,turns:r.turns});
        }catch(e){
          if(controller.signal.aborted)return;
          if(items.length===1||!e.message.startsWith('Не удалось уверенно')&&
            !e.message.startsWith('В выбранном')&&!e.message.startsWith('Для поиска говорящего'))throw e;
          skipped.push(c.name);
        }
      }
      if(controller.signal.aborted||source()!==s||!$('modal').open)return;
      if(!done.length)throw Error('Говорящего не удалось определить. Все рамки сохранены.');
      apply(done);
      pending=null;
      if(skipped.length){
        $('speakerInfo').textContent='Обработано '+done.length+' из '+items.length+'. Без изменений — '+skipped.slice(0,8).join(', ');
        $('stopSpeaker').hidden=$('speakerMeter').hidden=true;
      }else{
        $('modal').close();
        notify('Кадр по говорящему · клипов '+done.length+'. Проверьте переходы в режиме «Повтор».');
      }
    }catch(e){
      if(!controller.signal.aborted){reset();$('speakerInfo').textContent='Рамки не изменены.';throw e;}
    }finally{if(pending===controller)pending=null;}
  });
}

export function turnButtons(container,c,jump){
  container.replaceChildren();
  if(!c.motion?.length||!Array.isArray(c.turns))return;
  for(const entry of c.turns.slice(0,100)){
    if(!Array.isArray(entry))continue;
    const [t,x]=entry;
    if(!Number.isSafeInteger(t)||t<c.start||t>=c.end||!Number.isFinite(x))continue;
    const b=document.createElement('button');
    b.textContent=(x<.4?'← ':x>.6?'→ ':'• ')+clock(t,false);
    b.title='Перейти к говорящему · '+clock(t);
    b.onclick=()=>jump(t);container.append(b);
  }
}
