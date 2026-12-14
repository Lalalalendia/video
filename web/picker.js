import {speechMoments,audioMoments} from './moments.js';

self.onmessage=({data:{rows,wave,opts}})=>{
  try{
    const picks=rows?speechMoments(rows,opts,progress=>postMessage({progress})):audioMoments(wave,opts);
    postMessage({picks});
  }catch(e){postMessage({error:e.message});}
};
