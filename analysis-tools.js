// LOW END LAB — local-only spectral analysis, cabinet settings and saved profiles.
// DOM-free numeric helpers are exported so browser-free tests can verify units/limits.
const FREQ0 = 20, FREQ1 = 150, FREQ_STEP = 2, ROWS = (FREQ1-FREQ0)/FREQ_STEP+1;
const WINDOW = 1024, MAX_COLUMNS = 180, MAX_FILES = 64;
const PROFILE_KEY='low-end-lab.sub-profile.v1', PRESETS_KEY='low-end-lab.user-presets.v1';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const db=p=>p>0?10*Math.log10(p):-Infinity;
const SPECTRAL_FLOOR=-80;
const accepted=/\.(mp3|wav|m4a|flac)$/i;
const isFiniteNumber=x=>typeof x==='number'&&Number.isFinite(x);
const hann=Float64Array.from({length:WINDOW},(_,i)=>.5-.5*Math.cos(2*Math.PI*i/(WINDOW-1)));
const hannPower=hann.reduce((s,x)=>s+x*x,0);
const delay=()=>new Promise(resolve=>setTimeout(resolve,0));

function fft(real, imag) {
  const N=real.length;
  for(let i=1,j=0;i<N;i++){
    let bit=N>>1;for(;j&bit;bit>>=1)j^=bit;j^=bit;
    if(i<j){const t=real[i];real[i]=real[j];real[j]=t;const u=imag[i];imag[i]=imag[j];imag[j]=u;}
  }
  for(let len=2;len<=N;len*=2){
    const phi=-2*Math.PI/len, c=Math.cos(phi),s=Math.sin(phi),half=len/2;
    for(let i=0;i<N;i+=len){let r=1,q=0;
      for(let j=0;j<half;j++){
        const a=i+j,b=a+half,u=real[b]*r-imag[b]*q,v=real[b]*q+imag[b]*r;
        real[b]=real[a]-u;imag[b]=imag[a]-v;real[a]+=u;imag[a]+=v;
        const old=r;r=old*c-q*s;q=old*s+q*c;
      }
    }
  }
}
function lowpass(rate,cut=220){
  // Two cascaded Butterworth sections eliminate most alias energy before decimation.
  const omega=2*Math.PI*Math.min(cut,rate*.43)/rate,cos=Math.cos(omega),sin=Math.sin(omega);
  const a=sin/Math.SQRT2,n=1+a,b0=(1-cos)/2/n,b1=(1-cos)/n,b2=b0,a1=-2*cos/n,a2=(1-a)/n;
  let x1=0,x2=0,y1=0,y2=0;
  return x=>{const y=b0*x+b1*x1+b2*x2-a1*y1-a2*y2;x2=x1;x1=x;y2=y1;y1=y;return y;};
}
function decimate(buffer){
  const sr=buffer.sampleRate,channels=buffer.numberOfChannels;
  if(!Number.isFinite(sr)||sr<800||sr>192000||!Number.isInteger(channels)||channels<1||channels>32||!Number.isInteger(buffer.length)||buffer.length<1)throw Error('Неподдерживаемые параметры аудио.');
  // Bound analysis to five minutes even if the caller decodes a malformed/oversize file.
  const samples=Math.min(buffer.length,Math.floor(sr*300)),step=Math.max(1,Math.floor(sr/1000)),rate=sr/step;
  const count=Math.floor(samples/step),out=[];
  // Preserve stereo energy rather than mixing phases. More than two channels are explicitly averaged below
  // by analyzing the first two channels (the app's normal export stereo pair).
  for(let c=0;c<Math.min(2,channels);c++){
    const source=buffer.getChannelData(c),a=lowpass(sr),b=lowpass(sr),down=new Float32Array(count);
    let sum=0,k=0;
    for(let i=0;i<count*step;i++){
      const v=source[i];sum+=b(a(Number.isFinite(v)?v:0));
      if((i+1)%step===0){down[k++]=sum/step;sum=0;}
    }
    out.push(down);
  }
  return {rate,channels:out,duration:samples/sr,truncated:buffer.length>samples};
}
export function analyzeBassBuffer(buffer){
  const {rate,channels,duration,truncated}=decimate(buffer),n=channels[0].length;
  // Approximately half-overlapping 1-s Hann windows for short recordings. At most 180 evenly-spaced
  // samples on long recordings. The map explicitly says that it is sampled, not continuous.
  const last=Math.max(0,n-WINDOW),cols=Math.max(1,Math.min(MAX_COLUMNS,Math.floor(last/(WINDOW/2))+1));
  const map=new Float32Array(cols*ROWS),mean=new Float64Array(ROWS),time=new Float32Array(cols);
  let total=0,allPeak=0,minHz=Infinity,maxHz=0,active=0;
  const real=new Float64Array(WINDOW),imag=new Float64Array(WINDOW);
  for(let c=0;c<cols;c++){
    const start=cols===1?Math.floor(last/2):Math.round(last*c/(cols-1)),span=Math.min(WINDOW,n-start);
    time[c]=(start+span/2)/rate;
    const bands=new Float64Array(ROWS);
    for(const source of channels){
      for(let i=0;i<WINDOW;i++){real[i]=(i<span?source[start+i]:0)*hann[i];imag[i]=0;}
      fft(real,imag);
      const norm=2/(WINDOW*hannPower*channels.length);
      for(let k=1;k<WINDOW/2;k++){
        const f=k*rate/WINDOW;
        if(f<FREQ0-1||f>=FREQ1+1)continue;
        const row=clamp(Math.round((f-FREQ0)/FREQ_STEP),0,ROWS-1);
        bands[row]+=(real[k]*real[k]+imag[k]*imag[k])*norm;
      }
    }
    let peak=-1,idx=0,sum=0;
    for(let r=0;r<ROWS;r++){const power=bands[r];mean[r]+=power/cols;sum+=power;if(power>peak){peak=power;idx=r;}map[c*ROWS+r]=Math.max(SPECTRAL_FLOOR,db(power));}
    total+=sum/cols;allPeak=Math.max(allPeak,sum);
    if(sum>1e-6&&peak/sum>.08){active++;const hz=FREQ0+idx*FREQ_STEP;minHz=Math.min(minHz,hz);maxHz=Math.max(maxHz,hz);}
  }
  let dominant=0;for(let i=1;i<ROWS;i++)if(mean[i]>mean[dominant])dominant=i;
  return {map,mean,time,rows:ROWS,cols,duration,truncated,windowSeconds:WINDOW/rate,
    measuredStart:FREQ0,measuredEnd:FREQ1,step:FREQ_STEP,power:total,peakPower:allPeak,
    dominantHz:total>1e-6?FREQ0+dominant*FREQ_STEP:null,
    noteRange:active?[minHz,maxHz]:null,activeWindows:active,stereoAnalyzed:channels.length===2};
}
export function validateSubProfile(raw){
  if(!raw||typeof raw!=='object')return null;
  const values=['low','tuning','high'].map(k=>raw[k]);
  if(values.some(v=>v===''||v==null||typeof v==='boolean'||!Number.isInteger(Number(v))))return null;
  const [low,tuning,high]=values.map(Number);
  return low>=20&&high<=100&&high-low>=2&&tuning>=low&&tuning<=high?{low,tuning,high}:null;
}
export function recommendBass(analysis,profile){
  if(!analysis||!ArrayBuffer.isView(analysis.mean)||analysis.mean.length!==ROWS||!isFiniteNumber(analysis.power)||analysis.power<1e-6||analysis.dominantHz==null)return null;
  const p=validateSubProfile(profile),lo=p?p.low:20,hi=p?p.high:60;
  let best=lo,bestScore=-Infinity,bestPower=0;
  for(let hz=lo;hz<=hi;hz++){
    let power=0;
    for(let row=0;row<ROWS;row++){const delta=(FREQ0+row*FREQ_STEP)-hz;if(Math.abs(delta)<=4)power+=(1-Math.abs(delta)/5)*analysis.mean[row];}
    // Tuning is a mild, explicit user-supplied preference; musical content wins when near the range.
    const tuningWeight=p?Math.exp(-Math.abs(hz-p.tuning)/13):1;
    const score=Math.sqrt(Math.max(0,power)/analysis.power)*(.7+.3*tuningWeight)+((p?.tuning === hz) ? .065 : 0);
    if(score>bestScore){bestScore=score;best=hz;bestPower=power;}
  }
  // With almost no energy within the supported range, choose the provided tuning (or 33 Hz)
  // and a conservative initial rebass. Never infer cabinet safety, impedance or acoustic SPL.
  if(bestPower/analysis.power<.015)best=p?p.tuning:33;
  const ratio=bestPower/analysis.power,replace=ratio<.08,low=clamp(best-2,lo,hi-2),high=clamp(best+2,low+2,hi);
  const gain=replace?6:ratio<.25?6:3;
  return {hz:best,low,high,gain,replace,ratio,profile:p,
    settings:{band:low+'-'+high,custom:true,low,high,center:best,gain,attenuation:0,
      sustainMs:replace?125:50,mono:true,retune:replace?'replace':'add',reference:replace,smart:replace,screwed:false,
      transients:replace,adaptiveTail:replace,subsonic:p?clamp(p.low,0,Math.min(best-3,35)):clamp(best-9,0,25),
      width:100,synth:replace?95:70,remove:replace?70:0,attack:20,release:110,wet:65,monoHz:100}};
}
const numeric={gain:[0,12,1],attenuation:[0,12,1],sustainMs:[0,500,25],subsonic:[0,35,1],width:[50,200,5],synth:[0,150,5],remove:[0,100,5],attack:[5,100,5],release:[15,400,5],wet:[0,200,5],monoHz:[0,180,5]};
export function sanitizePreset(raw){
  if(!raw||typeof raw!=='object')return null;
  const m=/^(\d{2,3})-(\d{2,3})$/.exec(raw.band);
  if(!m)return null;const low=+m[1],high=+m[2];
  if(low<20||high>100||high-low<2)return null;
  if(!isFiniteNumber(raw.center)||raw.center<low||raw.center>high)return null;
  const v={band:low+'-'+high,low,high,center:Math.round(raw.center*2)/2,custom:raw.custom===true};
  for(const [key,[a,b,s]] of Object.entries(numeric))if(isFiniteNumber(raw[key])&&raw[key]>=a&&raw[key]<=b)v[key]=clamp(Math.round(raw[key]/s)*s,a,b);
  if([128,192,256,320].includes(raw.bitrate))v.bitrate=raw.bitrate;
  if(typeof raw.mono==='boolean')v.mono=raw.mono;
  if(['','add','replace'].includes(raw.retune))v.retune=raw.retune;
  for(const name of ['reference','smart','screwed','transients','adaptiveTail'])if(typeof raw[name]==='boolean')v[name]=raw[name];
  if(v.retune!=='replace')v.reference=v.smart=v.screwed=v.transients=v.adaptiveTail=false;
  if(v.reference!==true)v.smart=v.screwed=v.transients=v.adaptiveTail=false;
  return v;
}
export function selectFolderAudio(files){
  const supported=Array.from(files||[]).filter(f=>f&&typeof f.name==='string'&&accepted.test(f.name));
  return {files:supported.slice(0,MAX_FILES),ignored:Math.max(0,(files?.length||0)-supported.length),deferred:Math.max(0,supported.length-MAX_FILES)};
}
function readLocal(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback;}catch{return fallback;}}
function writeLocal(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{return false;}}
function validName(name){return typeof name==='string'&&name.trim().length>0&&name.trim().length<=40;}
function fmtPower(p){return p>0?db(p).toFixed(1)+' dBFS':'−∞ dBFS';}
function fmtTime(sec){return sec<60?sec.toFixed(sec<10?1:0)+' с':Math.floor(sec/60)+':'+String(Math.floor(sec%60)).padStart(2,'0');}
function node(tag,props={},...children){const el=document.createElement(tag);for(const [k,v]of Object.entries(props)){if(k==='class')el.className=v;else if(k==='text')el.textContent=v;else if(k in el&&k!=='role'&&!k.startsWith('aria-'))el[k]=v;else el.setAttribute(k,v);}el.append(...children);return el;}
function text(tag,s){return node(tag,{text:s});}
function button(label){return node('button',{type:'button',class:'tool-button',text:label});}
function field(name,input){return node('label',{class:'lab-analysis-field'},text('span',name),input);}
function color(level){
  const p=clamp((level+80)/65,0,1);
  // Fixed, shared scale between before and after — no per-track normalization.
  if(p<.4)return [12+40*p,20+115*p,33+138*p];
  if(p<.75){const q=(p-.4)/.35;return [28+32*q,66+112*q,88+4*q];}
  const q=(p-.75)/.25;return [60+195*q,178+65*q,92-44*q];
}
function drawMap(canvas,a){
  const width=640,height=228,ctx=canvas.getContext('2d');if(!ctx)return;
  canvas.width=width;canvas.height=height;const x=48,y=12,w=width-x-12,h=height-42;
  ctx.fillStyle='#11191b';ctx.fillRect(0,0,width,height);
  for(let col=0;col<a.cols;col++)for(let row=0;row<a.rows;row++){
    const [r,g,b]=color(a.map[col*a.rows+row]);
    ctx.fillStyle='rgb('+Math.round(r)+','+Math.round(g)+','+Math.round(b)+')';
    ctx.fillRect(x+Math.floor(w*col/a.cols),y+Math.floor(h*(a.rows-1-row)/a.rows),Math.ceil(w/a.cols),Math.ceil(h/a.rows));
  }
  ctx.font='12px system-ui';ctx.textBaseline='middle';ctx.fillStyle='#d5e0dc';ctx.strokeStyle='rgba(255,255,255,.23)';
  for(const f of [20,40,60,80,100,120,140,150]){const py=y+h*(1-(f-FREQ0)/(FREQ1-FREQ0));ctx.fillText(String(f)+' Гц',3,py);ctx.beginPath();ctx.moveTo(x,py);ctx.lineTo(x+w,py);ctx.stroke();}
  ctx.textBaseline='top';ctx.textAlign='left';ctx.fillText('0 с',x,y+h+7);ctx.textAlign='center';ctx.fillText(fmtTime(a.duration/2),x+w/2,y+h+7);ctx.textAlign='right';ctx.fillText(fmtTime(a.duration),x+w,y+h+7);
}
function describe(a){
  return 'Пик полосы: '+(a.dominantHz==null?'не выявлен':a.dominantHz+' Гц')+' · Энергия 20–150 Гц: '+fmtPower(a.power)+' · '+a.cols+' окон × '+a.windowSeconds.toFixed(2)+' с'+(a.activeWindows===0?' · мало выраженного баса':'')+(a.truncated?' · первые 5 минут':'');
}

export function mountAnalysisTools({anchor,getTracks,getSettings,applySettings,addFiles,decodeAudio,isBusy=()=>false,notify=()=>{}}){
  if(!anchor||!anchor.parentNode)throw Error('Не найдена панель аудиофайлов.');
  const root=node('section',{class:'lab-analysis setting-card','aria-labelledby':'lab-analysis-title'});
  const header=node('div',{class:'setting-heading'},node('div',{},node('h3',{id:'lab-analysis-title',text:'Анализ и личные профили'}),text('p','Локальный спектральный анализ, авто-ребасс и пакетная обработка.')));
  const trackSelect=node('select',{id:'lab-analysis-track','aria-label':'Трек для анализа'});
  const analyze=button('Построить карту'),auto=button('Авто-ребасс'),apply=button('Применить рекомендацию');apply.hidden=true;
  const analysisStatus=node('p',{class:'lab-analysis-status',role:'status','aria-live':'polite',text:'Добавь трек для анализа.'});
  const result=node('div',{class:'lab-analysis-result',hidden:true});
  const suggestion=node('p',{class:'lab-analysis-suggestion'});
  const maps=node('div',{class:'lab-analysis-maps'});
  result.append(suggestion,maps);
  const spectrumLegend=node('p',{class:'lab-analysis-small',text:'Цвет: −80 dBFS (тёмный) → −15 dBFS и выше (яркий), одинаковая шкала до/после. Полосы по 2 Гц, выборочные окна; не измерение SPL.'});
  result.append(spectrumLegend);
  const analysisBlock=node('div',{class:'lab-analysis-block'},text('h4','Частотная карта'),field('Трек',trackSelect),node('div',{class:'lab-analysis-actions'},auto,analyze,apply),analysisStatus,result);
  const savedState=readLocal(PROFILE_KEY,{});
  let profile=validateSubProfile(savedState?.profile);
  const profileEnabled=node('input',{type:'checkbox',checked:Boolean(profile&&savedState?.enabled===true)});
  const profileToggle=node('label',{class:'lab-analysis-toggle'},profileEnabled,text('span','Учитывать профиль моего сабвуфера'));
  const lowInput=node('input',{type:'number',min:20,max:98,step:1,value:profile?.low??25});
  const tuneInput=node('input',{type:'number',min:20,max:100,step:1,value:profile?.tuning??33});
  const highInput=node('input',{type:'number',min:22,max:100,step:1,value:profile?.high??55});
  const saveProfile=button('Сохранить профиль');
  const profileStatus=node('p',{class:'lab-analysis-status',role:'status',text:profile?'Сохранено: '+profile.low+'–'+profile.high+' Гц, настройка '+profile.tuning+' Гц.':'Укажи параметры, известные тебе (20–100 Гц).'});
  const profileBlock=node('div',{class:'lab-analysis-block'},text('h4','Профиль сабвуфера'),profileToggle,
    node('div',{class:'lab-analysis-three'},field('Нижняя, Гц',lowInput),field('Настройка короба, Гц',tuneInput),field('Верхняя, Гц',highInput)),
    node('div',{class:'lab-analysis-actions'},saveProfile),profileStatus,
    node('p',{class:'lab-analysis-small',text:'Параметры вводятся вручную. Это ограничение рекомендации, не проверка допустимого хода динамика, мощности или безопасности.'}));
  let presets=readLocal(PRESETS_KEY,[]);
  presets=Array.isArray(presets)?presets.slice(0,30).filter(p=>validName(p?.name)&&sanitizePreset(p.settings)).map(p=>({name:p.name.trim(),settings:sanitizePreset(p.settings)})):[];
  const presetName=node('input',{type:'text',maxLength:40,placeholder:'Например, Короб 33 Гц','aria-label':'Имя профиля'});
  const presetSelect=node('select',{'aria-label':'Сохранённый профиль'});
  const savePreset=button('Сохранить текущие настройки'),loadPreset=button('Применить'),removePreset=button('Удалить выбранный');
  const presetsStatus=node('p',{class:'lab-analysis-status',role:'status',text:'До 30 личных профилей. Настройки хранятся на этом устройстве.'});
  const presetsBlock=node('div',{class:'lab-analysis-block'},text('h4','Свои пресеты'),field('Название',presetName),savePreset,field('Список',presetSelect),
    node('div',{class:'lab-analysis-actions'},loadPreset,removePreset),presetsStatus);
  const folderInput=node('input',{type:'file',multiple:true,hidden:true,'aria-label':'Выбрать папку с треками'});
  folderInput.setAttribute('webkitdirectory','');folderInput.setAttribute('directory','');
  const folderButton=button('Выбрать папку с треками');
  const folderStatus=node('p',{class:'lab-analysis-status',role:'status',text:'MP3, WAV, FLAC и M4A, включая подпапки. После выбора нажми «Обработать» внизу.'});
  const folderBlock=node('div',{class:'lab-analysis-block'},text('h4','Пакетная обработка'),folderInput,folderButton,folderStatus);
  root.append(header,node('div',{class:'lab-analysis-grid'},analysisBlock,profileBlock,presetsBlock,folderBlock));
  anchor.parentNode.insertBefore(root,anchor);
  let trackSignature='',generation=0,running=false,current=null,beforeAnalysis=null,afterAnalysis=null,recommendation=null;
  const availableTracks=()=>Array.from(getTracks()||[]).filter(t=>t?.id&&t.file&&!t.invalid&&t.state!=='checking');
  const selected=()=>availableTracks().find(t=>String(t.id)===trackSelect.value)||null;
  const busy=()=>Boolean(isBusy());
  function resetResult(message){generation++;current=null;beforeAnalysis=afterAnalysis=recommendation=null;result.hidden=true;maps.replaceChildren();apply.hidden=true;if(message)analysisStatus.textContent=message;}
  function activeProfile(){return profileEnabled.checked?profile:null;}
  function renderPresets(wanted=''){
    const selectedName=wanted||presetSelect.value;
    presetSelect.replaceChildren(node('option',{value:'',text:presets.length?'Выбери профиль':'Нет сохранённых профилей'}));
    for(const p of presets)presetSelect.append(node('option',{value:p.name,text:p.name}));
    presetSelect.value=presets.some(p=>p.name===selectedName)?selectedName:'';
    refreshButtons();
  }
  function refreshButtons(){
    const locked=busy(),has=Boolean(selected());
    trackSelect.disabled=locked||!has;
    analyze.disabled=auto.disabled=locked||running||!has;
    apply.disabled=locked||running||!recommendation;
    folderButton.disabled=folderInput.disabled=locked;
    lowInput.disabled=tuneInput.disabled=highInput.disabled=saveProfile.disabled=profileEnabled.disabled=locked;
    presetName.disabled=savePreset.disabled=presetSelect.disabled=locked;
    loadPreset.disabled=removePreset.disabled=locked||!presetSelect.value;
  }
  function refresh(){
    const rows=availableTracks(),sig=rows.map(t=>String(t.id)).join('\n'),previous=trackSelect.value;
    if(sig!==trackSignature){
      trackSignature=sig;
      trackSelect.replaceChildren(...rows.map(t=>node('option',{value:String(t.id),text:t.file.name})));
      if(rows.some(t=>String(t.id)===previous))trackSelect.value=previous;
      else trackSelect.selectedIndex=rows.length?0:-1;
    }
    const now=selected();
    if(current&&(!now||now.id!==current.id||now.file!==current.file||now.outputBlob!==current.outputBlob))
      resetResult('Состав или MP3 трека изменился. Построй карту заново.');
    else if(!rows.length&&!running)analysisStatus.textContent='Добавь трек для анализа.';
    else if(rows.length&&!current&&!running&&analysisStatus.textContent==='Добавь трек для анализа.')analysisStatus.textContent='Выбери трек и действие.';
    refreshButtons();
  }
  function mapCard(title,a){
    const c=node('canvas',{'aria-label':title+' — частотная карта '+describe(a),role:'img'});
    c.textContent=describe(a);
    drawMap(c,a);
    return node('figure',{class:'lab-analysis-map'},text('figcaption',title),c,text('p',describe(a)));
  }
  function renderAnalysis(){
    result.hidden=false;maps.replaceChildren();
    if(beforeAnalysis)maps.append(mapCard('До обработки',beforeAnalysis));
    if(afterAnalysis)maps.append(mapCard('После обработки',afterAnalysis));
    else maps.append(node('p',{class:'lab-analysis-small',text:'Карта «после» появится после создания MP3 и повторного анализа.'}));
    recommendation=beforeAnalysis?recommendBass(beforeAnalysis,activeProfile()):null;
    suggestion.textContent=recommendation
      ? 'Рекомендация: '+recommendation.hz+' Гц · полоса '+recommendation.low+'–'+recommendation.high+' Гц · '+recommendation.gain+' дБ · '+(recommendation.replace?'ребасс':'мягкое усиление и добавление')+(recommendation.profile?' · в заданном профиле сабвуфера':'')
      : 'Выраженного баса в измеренных окнах не найдено. Автоматический подбор недоступен.';
    apply.hidden=!recommendation;
    refreshButtons();
  }
  function applyRecommendation(){
    if(!recommendation||busy())return false;
    applySettings(recommendation.settings);
    analysisStatus.textContent='Конфиг установлен: '+recommendation.hz+' Гц. Для записи MP3 нажми «Обработать».';
    return true;
  }
  async function runAnalysis(applyNow){
    const t=selected();if(!t||busy()||running)return;
    const token=++generation;running=true;current={id:t.id,file:t.file,outputBlob:t.outputBlob};
    beforeAnalysis=afterAnalysis=recommendation=null;result.hidden=true;apply.hidden=true;
    analysisStatus.textContent='Анализируем исходник локально…';refreshButtons();
    const valid=()=>token===generation&&selected()?.id===t.id&&selected()?.file===t.file;
    try{
      await delay();
      const original=await decodeAudio(t.file);
      if(!valid())return;
      beforeAnalysis=analyzeBassBuffer(original);
      if(!valid())return;
      if(t.outputBlob){
        analysisStatus.textContent='Анализируем готовый MP3…';await delay();
        const processed=await decodeAudio(t.outputBlob);
        if(!valid()||selected()?.outputBlob!==t.outputBlob)return;
        afterAnalysis=analyzeBassBuffer(processed);
      }
      if(!valid())return;
      renderAnalysis();
      analysisStatus.textContent=beforeAnalysis.truncated?'Готово: измерены первые 5 минут.':'Готово: карта измерена по выборочным окнам записи.';
      if(applyNow&&!applyRecommendation()&&recommendation&&busy())analysisStatus.textContent='Рекомендация готова. Примени её после текущей обработки.';
    }catch(error){if(valid()){analysisStatus.textContent='Не удалось проанализировать трек: '+(error?.message||'ошибка декодирования');result.hidden=true;apply.hidden=true;}}
    finally{running=false;refresh();}
  }
  function saveSubProfile(){
    if(busy())return;
    const next=validateSubProfile({low:lowInput.value,tuning:tuneInput.value,high:highInput.value});
    if(!next){profileStatus.textContent='Нужно: целые 20–100 Гц, нижняя < верхней (разница ≥ 2 Гц), настройка между ними.';return;}
    profile=next;
    const ok=writeLocal(PROFILE_KEY,{enabled:profileEnabled.checked,profile});
    profileStatus.textContent=(ok?'Сохранено: ':'Для текущего сеанса: ')+profile.low+'–'+profile.high+' Гц, настройка '+profile.tuning+' Гц.'+(ok?'':' Локальное хранилище недоступно.');
    if(beforeAnalysis)renderAnalysis();
  }
  trackSelect.addEventListener('change',()=>{resetResult('Выбран другой трек.');refresh();});
  analyze.addEventListener('click',()=>void runAnalysis(false));
  auto.addEventListener('click',()=>void runAnalysis(true));
  apply.addEventListener('click',applyRecommendation);
  saveProfile.addEventListener('click',saveSubProfile);
  profileEnabled.addEventListener('change',()=>{
    if(profileEnabled.checked&&!profile){
      saveSubProfile();
      if(!profile){profileEnabled.checked=false;return;}
    }else if(profile){
      const ok=writeLocal(PROFILE_KEY,{enabled:profileEnabled.checked,profile});
      profileStatus.textContent=(profileEnabled.checked?'Профиль включён.':'Профиль выключен.')+(ok?'':' Изменение действует до перезагрузки.');
      if(beforeAnalysis)renderAnalysis();
    }
  });
  presetSelect.addEventListener('change',refreshButtons);
  savePreset.addEventListener('click',()=>{
    if(busy())return;
    const name=presetName.value.trim(),settings=sanitizePreset(getSettings());
    if(!validName(name)||!settings){presetsStatus.textContent='Укажи название (1–40 символов) и допустимые настройки.';return;}
    const idx=presets.findIndex(p=>p.name===name);
    if(idx<0&&presets.length>=30){presetsStatus.textContent='Лимит 30 профилей. Удали ненужный или замени профиль с тем же названием.';return;}
    if(idx>=0)presets[idx]={name,settings};else presets.push({name,settings});
    const ok=writeLocal(PRESETS_KEY,presets);renderPresets(name);
    presetsStatus.textContent=(idx>=0?'Обновлён':'Создан')+' профиль «'+name+'».'+(ok?'':' Только текущий сеанс: хранилище недоступно.');
  });
  loadPreset.addEventListener('click',()=>{
    if(busy())return;
    const p=presets.find(p=>p.name===presetSelect.value),s=p&&sanitizePreset(p.settings);
    if(s){applySettings(s);presetName.value=p.name;presetsStatus.textContent='Применён профиль «'+p.name+'».';}
  });
  removePreset.addEventListener('click',()=>{
    if(busy())return;const name=presetSelect.value;presets=presets.filter(p=>p.name!==name);
    const ok=writeLocal(PRESETS_KEY,presets);renderPresets();
    presetsStatus.textContent='Удалён профиль «'+name+'».'+(ok?'':' Только текущий сеанс: хранилище недоступно.');
  });
  folderButton.addEventListener('click',()=>{if(!busy())folderInput.click();});
  folderInput.addEventListener('change',()=>{
    if(!busy()){
      const batch=selectFolderAudio(folderInput.files);
      if(batch.files.length)addFiles(batch.files);
      folderStatus.textContent=batch.files.length?'В очередь передано '+batch.files.length+' аудиофайлов.'+(batch.ignored?' Других файлов пропущено: '+batch.ignored+'.':'')+(batch.deferred?' Лимит '+MAX_FILES+' на выбор; остальные ('+batch.deferred+') добавь отдельным набором.':''):'Поддерживаемых аудиофайлов в выбранной папке нет.';
    }
    folderInput.value='';refresh();
  });
  renderPresets();refresh();
  return {refresh,destroy(){generation++;root.remove();}};
}
