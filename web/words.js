export function aligned(q){
  return Array.isArray(q.beats)&&q.beats.length===q.text.trim().split(/\s+/u).length&&
    q.beats.every((t,i)=>Number.isSafeInteger(t)&&q.start<=t&&t<q.end&&(!i||t>q.beats[i-1]));
}

// The same grouping and weighted fallback are used by the batch renderer.
export function phrase(q,t,single=false){
  if(t<q.start||t>=q.end||!q.text.trim())return null;
  const words=q.text.trim().split(/\s+/u);
  const sizes=words.map(w=>[...w].length+1);
  const total=sizes.reduce((a,b)=>a+b,0);
  let offset=0;
  const times=aligned(q)?q.beats:sizes.map(size=>{
    const start=q.start+Math.floor((q.end-q.start)*offset/total);
    offset+=size;
    return start;
  });
  const hot=times.findLastIndex(at=>at<=t);
  if(hot===-1)return null;
  if(single)return {words:[words[hot]],hot:0};
  let first=0;
  while(first<words.length){
    let end=first+1,len=sizes[first]-1;
    while(end<words.length&&end-first<4&&len+sizes[end]<=23)len+=sizes[end++];
    if(hot<end)return {words:words.slice(first,end),hot:hot-first};
    first=end;
  }
}

export function paintWords(ctx,cues,t,mode,caption){
  const blocks=cues.map(q=>phrase(q,t,mode==='single')).filter(Boolean);
  ctx.save();
  ctx.font='bold 69px Arial';ctx.textAlign='left';ctx.textBaseline='top';
  ctx.lineWidth=11;ctx.lineJoin='round';ctx.strokeStyle='#101010';
  let y=1610-(caption?140:0);
  for(const block of blocks.reverse()){
    const words=block.words;
    const space=ctx.measureText(' ').width;
    const widths=words.map(w=>ctx.measureText(w).width);
    const lines=[[]];let length=0;
    for(let i=0;i<words.length;i++){
      if(length&&length+widths[i]>940){lines.push([]);length=0;}
      lines.at(-1).push(i);length+=widths[i]+space;
    }
    for(const row of lines.reverse()){
      y-=82;
      const lineWidth=row.reduce((n,i)=>n+Math.min(widths[i],940)+space,-space);
      let x=(1080-lineWidth)/2;
      for(const i of row){
        ctx.fillStyle=i===block.hot?'#ffdb5e':'white';
        ctx.strokeText(words[i],x,y,940);ctx.fillText(words[i],x,y,940);
        x+=widths[i]+space;
      }
    }
  }
  ctx.restore();
}
