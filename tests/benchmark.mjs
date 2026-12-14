import {performance} from 'node:perf_hooks';
import {createHash} from 'node:crypto';
import {speechMoments} from '../web/moments.js';
const n=Number(process.argv[2]||1800);
const rows=Array.from({length:n},(_,i)=>({start:i*2000,end:i*2000+1900,text:[
  'Как снять хороший портрет в студии '+i+'?',
  'Сначала настроим фокус и диафрагму,',
  'затем проверим экспозицию кадра.',
  'Свет падает слева под углом '+(i%90)+' градусов.',
  'Итак, что будет дальше?',
  'У нас остались ещё четыре кадра.',
  'Первый способ поможет получить красивое боке.',
  'Поэтому положим отражатель с другой стороны.',
  'Уточняем важные детали для кадра '+i+'.',
  'Перейдём к следующей части.'
][i%10]}));
for(const [length,keywords] of [[30000,''],[30000,'фокус,экспозиция'],[180000,'']]){
 const times=[];
 let result;
 for(let r=0;r<5;r++){
 const a=performance.now();
 result=speechMoments(rows,{duration:n*2000,length,count:10,keywords});
 times.push(Math.round(performance.now()-a));
 }
 console.log(n,length,keywords||'-',times.sort((a,b)=>a-b)[2]+' ms',result.length,createHash("sha256").update(JSON.stringify(result)).digest('hex').slice(0,12));
}
