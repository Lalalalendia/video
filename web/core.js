export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const pad = (n, digits = 2) => String(n).padStart(digits, '0');

export function clock(ms, precise = true) {
  ms = Math.max(0, Math.round(ms));
  const seconds = Math.floor(ms / 1000);
  const h = Math.floor(seconds / 3600);
  return (h ? pad(h) + ':' : '') + pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60)
    + (precise ? '.' + pad(ms % 1000, 3) : '');
}

export function parseTime(value) {
  const tokens = String(value).trim().replace(',', '.').split(':');
  if (tokens.length > 3 || !tokens.every((s, i) =>
    (i === tokens.length - 1 ? /^\d+(\.\d{1,3})?$/ : /^\d+$/).test(s) && (!i || Number(s) < 60)))
    throw Error('Введите время в формате ЧЧ:ММ:СС.ммм или в секундах');
  return Math.round(tokens.reduce((sum, n) => 60 * sum + Number(n), 0) * 1000);
}

export function intervals(text, duration) {
  const lines = text.trim().split(/\r?\n/).filter(s => s.trim() && !s.trim().startsWith('#'));
  if (!lines.length) throw Error('Вставьте хотя бы один интервал');
  return lines.map((row, i) => {
    const m = row.trim().match(/^([\d:.]+)(?:\s*[,;–—-]+>?\s*|\s+)([\d:.]+)(?:[\s,;]+(.*))?$/);
    if (!m) throw Error('Проверьте строку ' + (i + 1));
    const start = parseTime(m[1]), end = parseTime(m[2]);
    if (end > duration || end - start < 100) throw Error('Интервал вне видео или короче 0,1 с в строке ' + (i + 1));
    return {start, end, name: m[3]?.trim().slice(0, 150)};
  });
}

export function captions(text) {
  const cues = [];
  for (const block of text.replaceAll('\r','').trim().split(/\n\s*\n/)) {
    const lines = block.split('\n'), k = lines.findIndex(l => l.includes('-->'));
    if (k < 0) continue;
    const [a,b] = lines[k].split('-->');
    const start = parseTime(a), end = parseTime(b.trim().split(/\s/)[0]);
    const body = lines.slice(k+1).join('\n').replace(/<[^>]*>/g, '').trim();
    if (body && end > start) cues.push({start, end, text: body.slice(0,500)});
  }
  if (!cues.length) throw Error('Субтитры не найдены. Проверьте формат и кодировку UTF-8.');
  return cues.sort((a,b) => a.start-b.start);
}

// Prefer long quiet stretches near the requested cut, without dropping any speech between clips.
export function split(duration, length, overlap, wave = null) {
  if (![duration,length,overlap].every(Number.isSafeInteger) || length < 1000 ||
      overlap < 0 || overlap >= length || duration < 100)
    throw Error('Длина от 1 секунды. Перекрытие должно быть меньше длины.');
  const result = [];
  let start = 0;
  while (start < duration) {
    if (result.length >= 10000) throw Error('Больше 10 000 клипов. Увеличьте шаг.');
    let end = Math.min(start + length, duration);
    if (wave && end < duration) {
      let best = Infinity, at = end;
      const radius = Math.min(6000,(length-overlap) * .28);
      for (let k=Math.max(2,Math.ceil((end-radius)/100)); k<=Math.min(wave.length-3,(end+radius)/100); k++) {
        const level = Math.max(wave[k-1],wave[k],wave[k+1]);
        const score = level + Math.abs(k*100-end)/radius*25 + .15*(wave[k-2]+wave[k+2]);
        if (level < 100 && score < best) { best=score; at=k*100; }
      }
      end=at;
    }
    if (duration-end < 100) end=duration;
    result.push({start,end});
    if (end===duration) break;
    start=end-overlap;
  }
  return result;
}

export function crop(width,height,clip,t) {
  const h=Math.min(height,width*16/9)/clip.zoom, w=h*9/16;
  const f=clamp((t-clip.start)/(clip.end-clip.start),0,1);
  const x=clip.motion?.length?trackedX(clip.motion,t,width,w):clip.x+((clip.pan??clip.x)-clip.x)*f;
  return {x:(width-w)*x, y:(height-h)*clip.y, w, h};
}

export function validMotion(points,duration){
  return points===undefined||Array.isArray(points)&&points.length<=128&&points.every((p,i)=>
    Array.isArray(p)&&p.length===2&&Number.isSafeInteger(p[0])&&p[0]>=0&&p[0]<=duration&&
    (!i||p[0]>points[i-1][0])&&Number.isFinite(p[1])&&p[1]>=0&&p[1]<=1);
}

function trackedX(points,time,width,w){
  const pos=([,cx])=>clamp((cx*width-w/2)/Math.max(1,width-w),0,1);
  let i=0;
  while(i<points.length&&points[i][0]<=time)i++;
  if(!i)return pos(points[0]);
  const prev=points[i-1],next=points[i];
  if(!next)return pos(prev);
  const fraction=(time-prev[0])/(next[0]-prev[0]);
  return pos(prev)+(pos(next)-pos(prev))*fraction;
}
