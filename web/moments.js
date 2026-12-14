import {aligned} from './words.js';
import {clamp} from './core.js';

const normalized = s => s.toLowerCase().replaceAll('ё','е').replace(/\s+/gu,' ').trim();
const stop = /[.!?…。！？][»”"')\]]*$/u;
const hook = /^(почему|зачем|когда|сколько|что если|как |главн|вот |никогда|секрет|проблем|ошибк|представ|оказывается|на самом деле|how |why |what if|imagine|never |here.s )/iu;
const filler = /^(?:ну|эм|ээ|типа|значит|как бы|uh|um|so)[ ,.…]/iu;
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

function rank(list,count,rows) {
  const kept=[];
  list.sort((a,b)=>b.score-a.score||a.start-b.start);
  for(const item of list) {
    if(kept.some(c=>c.start<item.end&&item.start<c.end))continue;
    if(rows){
      item.words=new Set();
      for(let j=item.i;j<=item.j;j++)for(const id of rows[j].ids)item.words.add(id);
    }
    if(item.distinct>=5 && kept.some(c=>{
      let common=0;
      for(const token of item.words)if(c.words.has(token))common++;
      return common/Math.max(c.words.size,item.words.size)>.78;
    })){item.words=null;continue;}
    kept.push(item);
    if(kept.length>=count)break;
  }
  if(rows)return kept;
  return kept.map(({start,end,name,reason,excerpt})=>({start,end,name,reason,excerpt}));
}

function options({duration,length,count}) {
  if(![duration,length,count].every(Number.isSafeInteger)||duration<100||length<3000||length>180000||count<1||count>50)
    throw Error('Укажите длительность от 3 до 180 с и количество от 1 до 50.');
}

// Normalize and tokenize each cue just once. Rows share numeric token IDs.
// The joined search text also supports a phrase spanning several subtitle rows.
function indexRows(cues,duration,keywords){
  let offset=0;
  const vocab=new Map();
  const rows=cues.filter(q=>q.start<duration&&q.end>0&&q.text.trim()).map(q=>{
    const text=q.text.trim().replace(/\s+/gu,' '), lower=normalized(text);
    const ids=(lower.match(/[\p{L}\d]+/gu)||[]).map(word=>{
      if(!vocab.has(word))vocab.set(word,vocab.size);
      return vocab.get(word);
    });
    const row={start:Math.max(0,q.start),end:Math.min(duration,q.end),text,lower,offset,ids,
      question:text.includes('?'),number:/\d/.test(text),stop:stop.test(text)};
    offset+=lower.length+1;
    return row;
  });
  const joined=keywords.length?rows.map(r=>r.lower).join(' '):'';
  const ends=keywords.map(word=>{
    const result=new Float64Array(rows.length);
    let at=-1;
    for(let i=0;i<rows.length;i++){
      if(at<rows[i].offset){
        at=joined.indexOf(word,rows[i].offset);
        if(at===-1)at=Infinity;
      }
      result[i]=at+word.length;
    }
    return result;
  });
  return {rows,ends,seen:new Uint32Array(vocab.size)};
}

function describe(item,rows,keywords){
  const {i,j,hit,lead,question,cleanStart,cleanEnd}=item;
  const body=rows.slice(i,j+1).map(r=>r.text).join(' ');
  const reason=[];
  if(hit!==-1)reason.push('Тема «'+keywords[hit]+'»');
  if(lead)reason.push('Вопрос или акцент в начале');
  else if(question)reason.push('Есть вопрос');
  if(cleanStart&&cleanEnd)reason.push('Границы по репликам');
  if(!reason.length)reason.push('Связный участок речи');
  return {start:item.start,end:item.end,name:body.slice(0,64).trim(),
    reason:reason.join(' · '),excerpt:body.slice(0,175)+(body.length>175?'…':'')};
}

export function speechMoments(cues,opts,progress) {
  options(opts);
  const {duration,length,count}=opts;
  const keywords=(opts.keywords||'').split(/[,;\n]/).map(normalized).filter(Boolean).slice(0,20);
  const {rows,ends,seen}=indexRows(cues,duration,keywords);
  const items=[];
  const max=length*1.35;
  const min=Math.min(length*.5,duration*.55,12000);
  for(let i=0;i<rows.length;i++){
    if(progress&&i%256===0)progress(Math.floor(i/rows.length*90));
    const first=rows[i], prev=rows[i-1];
    const cleanStart=!prev||first.start-prev.end>=470||prev.stop;
    const lead=hook.test(first.text)||first.question, penalty=filler.test(first.text)?1.2:0;
    let best=null,last=first.start,spoken=0,gaps=0,distinct=0,tokens=0,chars=0;
    let question=false,number=false;
    for(let j=i;j<rows.length&&j<i+180;j++){
      const q=rows[j];
      if(q.start-last>3200)break;
      const end=Math.max(last,q.end),size=end-first.start;
      if(size>max)break;
      spoken+=Math.max(0,q.end-Math.max(q.start,last));
      gaps+=Math.max(0,q.start-last-750);
      last=end;
      question||=q.question;number||=q.number;
      chars+=q.text.length+(j>i?1:0);
      tokens+=q.ids.length;
      for(const token of q.ids)if(seen[token]!==i+1){
        seen[token]=i+1;distinct++;
      }
      if(size<min||spoken<.4*size||size<100||(tokens<3&&chars<10))continue;
      const next=rows[j+1];
      if(next && next.start<end && next.end>end)continue;
      const cleanEnd=!next||next.start-end>=550||q.stop;
      const target=1-Math.abs(size-length)/length;
      const base=3*target+(cleanStart?1.9:0)+(cleanEnd?2:0)+(lead?1.7:0)
        +spoken/size-gaps/size-penalty;
      if(best && base+2.8<best.score)continue;
      const variety=distinct/Math.max(1,tokens);
      if(tokens>10&&variety<.22)continue;
      let hits=0,hit=-1;
      for(let k=0;k<ends.length;k++){
        if(ends[k][i]>q.offset+q.lower.length)continue;
        if(!hits)hit=k;
        if(++hits===2)break;
      }
      if(keywords.length&&!hits)continue;
      const score=base+variety+(question?.65:0)+(number?.35:0)+hits*.4;
      if(best && best.score>=score)continue;
      const start=Math.max(0,first.start-Math.min(120,Math.max(0,first.start-(prev?.end??0))/2));
      const tail=Math.min(210,Math.max(0,(next?.start??duration)-end)/2);
      best={start:Math.floor(start),end:Math.min(duration,Math.ceil(end+tail)),
        i,j,hit,lead,question,cleanStart,cleanEnd,score,distinct};
    }
    if(best)items.push(best);
  }
  if(progress)progress(95);
  return rank(items,count,rows).map(item=>describe(item,rows,keywords));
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
  const track=rows.filter(q=>q.start<duration&&q.text.trim()).map(q=>{
    const row={start:q.start,end:Math.min(duration,q.end),text:q.text.trim()};
    if(aligned({...row,beats:q.beats}))row.beats=q.beats;
    return row;
  }).sort((a,b)=>a.start-b.start);
  if(rows.length&&!track.length)throw Error('Реплик в пределах видео нет.');
  return track;
}
