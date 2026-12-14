import {clock,clamp} from './core.js';

export function followControls({$,api,dialog,click,notify,error,source,active,stopPreview,apply}){
  const canvas=$('aimFrame'), ctx=canvas.getContext('2d');
  let session;
  function paint(s){
    ctx.putImageData(s.frame,0,0);
    if(!s.point)return;
    const {x,y}=s.point, side=37;
    const left=clamp(x*canvas.width-side/2,1,canvas.width-side-1);
    const top=clamp(y*canvas.height-side/2,1,canvas.height-side-1);
    ctx.strokeStyle='#191a1f';ctx.lineWidth=4;ctx.strokeRect(left,top,side,side);
    ctx.strokeStyle='#ff976b';ctx.lineWidth=2;ctx.strokeRect(left,top,side,side);
  }
  canvas.onpointerdown=e=>{
    const s=session;
    if(!s?.frame||s.running)return;
    const r=canvas.getBoundingClientRect();
    s.point={x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1)};
    paint(s);$('analyze').disabled=false;$('error').hidden=true;
  };
  function close(){
    const s=session;session=null;
    if(!s)return;
    clearTimeout(s.timer);
    if(s.running)api('focus/stop',s.data).catch(()=>{});
  }
  $('modal').addEventListener('close',()=>{if(!$('modal').open)close();});
  click('follow',async()=>{
    stopPreview();close();
    const s=session={clip:active(),data:{source:source().id,job:crypto.randomUUID()}};
    dialog('follow','Ведение объекта');
    $('focusInfo').textContent='Получаю первый кадр…';
    $('focusMeter').hidden=true;canvas.hidden=true;
    $('analyze').disabled=true;$('analyze').textContent='Рассчитать движение';
    const {pixels,height}=await api('focus/frame',{...s.data,start:s.clip.start});
    if(session!==s)return;
    canvas.width=480;canvas.height=height;
    const image=ctx.createImageData(480,height);
    for(let i=0,j=0;i<pixels.length;i+=3,j+=4){
      image.data[j]=pixels[i];image.data[j+1]=pixels[i+1];image.data[j+2]=pixels[i+2];image.data[j+3]=255;
    }
    s.frame=image;paint(s);canvas.hidden=false;
    $('focusInfo').textContent='Нажмите на контрастную деталь объекта в первом кадре. Рамка будет двигаться по горизонтали. Лучше выбрать сцену без склеек.';
  });
  async function poll(s){
    if(session!==s||!s.running)return;
    try{
      const n=await api('focus/progress',s.data);
      if(session!==s||!s.running)return;
      if(n!==null)$('focusMeter').value=n;
      s.timer=setTimeout(()=>poll(s),500);
    }catch(e){if(session===s)error(e);}
  }
  click('analyze',async()=>{
    const s=session;if(!s)return;
    if(s.running){$('modal').close();return;}
    s.running=true;$('error').hidden=true;
    $('focusMeter').value=0;$('focusMeter').hidden=false;
    $('analyze').textContent='Остановить';
    s.timer=setTimeout(()=>poll(s),300);
    try{
      const result=await api('focus/run',{...s.data,...s.point,start:s.clip.start,end:s.clip.end});
      if(session!==s||active()!==s.clip||!$('modal').open)return;
      apply(result.motion);
      $('modal').close();
      notify(result.lost?'Объект потерян в '+clock(result.until)+'. Дальше рамка остаётся на месте.':
        'Движение рассчитано. Проверьте клип кнопкой «Повтор».');
    }catch(e){if(session===s)throw e;}
    finally{
      s.running=false;clearTimeout(s.timer);
      if(session===s){$('focusMeter').hidden=true;$('analyze').textContent='Рассчитать движение';}
    }
  });
  click('unfollow',()=>apply([]));
}
