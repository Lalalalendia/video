import {clamp} from './core.js';

const normalized = s => s.toLowerCase().replaceAll('ё','е').replace(/\s+/gu,' ').trim();
const stop = /[.!?…。！？][»”"')\]]*$/u;
const hook = /^(почему|зачем|когда|сколько|что если|как |главн|вот |никогда|секрет|проблем|ошибк|представ|оказывается|на самом деле|how |why |what if|imagine|never |here.s )/iu;
const filler = /^(?:ну|эм|ээ|типа|значит|как бы|uh|um|so)[ ,.…]/iu;
const tokenize = text => normalized(text).match(/[\p{L}\d]+/gu) || [];

export function searchCues(cues, query) {
  const match=normalized(query);
  return cues.map((q,id)=>({q,id})).filter(({q})=>!match||normalized(q.text).includes(match));
}

export function asSrt(cues) {
  function stamp(t) {
    const n=Math.floor(t/1000);
    const two=x=>String(x).padStart(2,'0');
    return [two(Math.floor(n/3600)),two(Math.floor(n/60)%60),two(n%60)].join(':')
        +','+String(t%1000).padStart(3,'0');
  }
  return cues.map((q,i)=>(i+1)+'\n'+stamp(q.start)+' --> '+stamp(q.end)+'\n'+q.text.trim()+'\n').join('\n');
}

// Cached prefix maxima keep overlapping speaker lines visible at the edges of a cut.
export function cueIndex(cues) {
  let latest=0;
  const maxEnd=cues.map(q=>latest=Math.max(latest,q.end));
  return (a,b)=>{
    let lo=0,hi=cues.length;
    while(lo<hi){
      const m=(lo+hi)>>1;
      if(maxEnd[m]<=a)lo=m+1;else hi=m;
    }
    const result=[];
    for(let i=lo;i<cues.length&&cues[i].start<b;i++)if(cues[i].end>a)result.push(cues[i]);
    return result;
  };
}

function rank(list,count) {
  const kept=[];
  list.sort((a,b)=>b.score-a.score||a.start-b.start);
  for(const item of list) {
    if(kept.some(c=>c.start<item.end&&item.start<c.end))continue;
    if(item.words?.size>=5 && kept.some(c=>{
      let common=0;
      for(const token of item.words)if(c.words.has(token))common++;
      return common/Math.max(c.words.size,item.words.size)>.78;
    }))continue;
    kept.push(item);
    if(kept.length>=count)break;
  }
  return kept.map(({start,end,name,reason,excerpt})=>({start,end,name,reason,excerpt}));
}

function options({duration,length,count}) {
  if(![duration,length,count].every(Number.isSafeInteger)||duration<100||length<3000||length>180000||count<1||count>50)
    throw Error('Укажите длительность от 3 до 180 с и количество от 1 до 50.');
}

export function speechMoments(cues,opts) {
  options(opts);
  const {duration,length,count}=opts;
  const keywords=(opts.keywords||'').split(/[,;\n]/).map(normalized).filter(Boolean).slice(0,20);
  const rows=cues.filter(q=>q.start<duration&&q.end>0&&q.text.trim()).map(q=>({
    start:Math.max(0,q.start),end:Math.min(duration,q.end),text:q.text.trim().replace(/\s+/g,' ')
  }));
  const items=[];
  const max=length*1.35;
  const min=Math.min(length*.5,duration*.55,12000);
  for(let i=0;i<rows.length;i++){
    const first=rows[i], prev=rows[i-1];
    const cleanStart=!prev||first.start-prev.end>=470||stop.test(prev.text);
    const lead=hook.test(first.text)||first.text.includes('?');
    let best=null, body='', last=first.start, spoken=0, gaps=0;
    for(let j=i;j<rows.length&&j<i+180;j++){
      const q=rows[j];
      if(q.start-last>3200)break;
      const end=Math.max(last,q.end),size=end-first.start;
      if(size>max)break;
      spoken+=Math.max(0,q.end-Math.max(q.start,last));
      gaps+=Math.max(0,q.start-last-750);
      last=end;
      body+=(body?' ':'')+q.text;
      if(size<min||spoken<.4*size||size<100)continue;
      const next=rows[j+1];
      if(next && next.start<end && next.end>end)continue;
      const cleanEnd=!next||next.start-end>=550||stop.test(q.text);
      const target=1-Math.abs(size-length)/length;
      const base=3*target+(cleanStart?1.9:0)+(cleanEnd?2:0)+(lead?1.7:0)
        +spoken/size-gaps/size-(filler.test(first.text)?1.2:0);
      if(best && base+2.8<best.score)continue;
      const text=normalized(body);
      const hits=keywords.filter(k=>text.includes(k));
      if(keywords.length&&!hits.length)continue;
      const tokens=tokenize(body);
      if(tokens.length<3 && body.length<10)continue;
      const words=new Set(tokens);
      const variety=words.size/Math.max(1,tokens.length);
      if(tokens.length>10&&variety<.22)continue;
      const score=base+variety+(body.includes('?')?.65:0)+(/\d/.test(body)?.35:0)+Math.min(.8,hits.length*.4);
      if(best && best.score>=score)continue;
      const start=Math.max(0,first.start-Math.min(120,Math.max(0,first.start-(prev?.end??0))/2));
      const tail=Math.min(210,Math.max(0,(next?.start??duration)-end)/2);
      const reason=[];
      if(hits.length)reason.push('Тема «'+hits[0]+'»');
      if(lead)reason.push('Вопрос или акцент в начале');
      else if(body.includes('?'))reason.push('Есть вопрос');
      if(cleanStart&&cleanEnd)reason.push('Границы по репликам');
      if(!reason.length)reason.push('Связный участок речи');
      best={start:Math.floor(start),end:Math.min(duration,Math.ceil(end+tail)),name:body.slice(0,64).trim(),
        reason:reason.join(' · '),excerpt:body.slice(0,175)+(body.length>175?'…':''),score,words};
    }
    if(best)items.push(best);
  }
  return rank(items,count);
}

// No speech interpretation in this mode. Compare 100 ms RMS bins against the
// recording's own noise floor and prefer sustained, changing sound over spikes.
export function audioMoments(wave,opts) {
  options(opts);
  const {duration,length,count}=opts;
  const n=Math.min(wave.length,Math.ceil(duration/100)),width=Math.min(n,Math.round(length/100));
  if(n<2)return [];
  const bins=new Uint32Array(256);
  for(let i=0;i<n;i++)bins[wave[i]]++;
  let floor=0, sum=0;
  for(;floor<255;floor++){sum+=bins[floor];if(sum>=.15*n)break;}
  const threshold=Math.max(28,floor-8);
  const prefix=[0],voiced=[0],change=[0];
  for(let i=0;i<n;i++){
    const level=wave[i];
    prefix.push(prefix[i]+Math.max(0,level-threshold));
    voiced.push(voiced[i]+Number(level>threshold));
    change.push(change[i]+(i?Math.abs(level-wave[i-1]):0));
  }
  function quiet(pos){
    if(pos===0||pos===n)return pos;
    let best=Infinity,at=pos;
    const r=Math.min(30,Math.floor(width*.12));
    for(let p=Math.max(1,pos-r);p<=Math.min(n-1,pos+r);p++){
      const cost=Math.max(wave[p],wave[p-1])+Math.abs(p-pos)*.85;
      if(cost<best){best=cost;at=p;}
    }
    return at;
  }
  const items=[],step=Math.max(3,Math.floor(width/5));
  for(let i=0;;i=Math.min(n-width,i+step)){
    const a=quiet(i), b=quiet(i+width);
    const busy=(voiced[b]-voiced[a])/(b-a);
    const variety=(change[b]-change[a])/(b-a);
    if(busy>=.35 && variety>.5){
      const score=(prefix[b]-prefix[a])/(b-a)+Math.min(24,variety)+busy*12;
      items.push({start:a*100,end:b===n?Math.min(duration,n*100+99):b*100,score,
        name:'Активный звук · '+Math.floor(a/10)+' с',reason:'Изменение громкости',
        excerpt:'Звук выше порога в '+Math.round(busy*100)+'% фрагмента'});
    }
    if(i===n-width)break;
  }
  return rank(items,count);
}

export function normalizeTrack(rows,duration) {
  if(!Array.isArray(rows) || rows.some(q=>!q || !Number.isSafeInteger(q.start) ||
    !Number.isSafeInteger(q.end) || q.start<0 || q.end<=q.start ||
    typeof q.text!=='string' || Array.from(q.text).length>500))
    throw Error('Проверьте текст и время реплик.');
  const track=rows.filter(q=>q.start<duration&&q.text.trim()).map(({start,end,text})=>({
    start,end:Math.min(duration,end),text:text.trim()
  })).sort((a,b)=>a.start-b.start);
  if(rows.length&&!track.length)throw Error('Реплик в пределах видео нет.');
  return track;
}
