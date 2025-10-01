// ---------- helpers ----------
const $  = (q)=>document.querySelector(q);
const $$ = (q)=>document.querySelectorAll(q);
const BACKEND = ()=>localStorage.getItem('ps_backend') || 'http://localhost:8000';

// --- global guards to prevent any auto navigation/reload ---
document.addEventListener('submit', (e) => {
  e.preventDefault();
  e.stopPropagation();
}, true);

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href="#"], a[href=""], a[href^="javascript:"]');
  if (a) { e.preventDefault(); e.stopPropagation(); }
}, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && /(INPUT|SELECT|TEXTAREA)/.test(e.target?.tagName)) {
    e.preventDefault();
    e.stopPropagation();
  }
}, true);

// ---------- tabs + theme (hardened) ----------
function switchTab(id){
  if (typeof id !== 'string' || !id.trim() || !document.getElementById(id)) return;
  $$('.tab-btn').forEach(b=>b.classList.toggle('active', b.dataset.tab===id));
  $$('.tab').forEach(s=>s.classList.toggle('active', s.id===id));
  try { localStorage.setItem('ps_active_tab', id); } catch {}
}

$$('.tab-btn').forEach(b=>{
  b.addEventListener('click', (e)=>{
    e.preventDefault(); e.stopPropagation();
    switchTab(b.dataset.tab);
  });
});
$$('.go-btn').forEach(b=>{
  b.addEventListener('click', (e)=>{
    e.preventDefault(); e.stopPropagation();
    switchTab(b.dataset.tab);
  });
});

document.addEventListener('DOMContentLoaded', ()=>{
  const activeNow = document.querySelector('.tab.active')?.id;
  const last = localStorage.getItem('ps_active_tab');
  const pick = last && document.getElementById(last) ? last : (activeNow || 'home');
  switchTab(pick);
});

const themeToggle = $('#themeToggle');
function applyTheme(){
  const t = localStorage.getItem('theme') || 'light';
  document.documentElement.classList.toggle('dark', t==='dark');
  if (themeToggle) themeToggle.textContent = t==='dark' ? '☀️' : '🌙';
}
if (themeToggle){
  themeToggle.onclick = ()=>{
    const t = (localStorage.getItem('theme') || 'light') === 'light' ? 'dark':'light';
    localStorage.setItem('theme', t);
    applyTheme();
  };
}
applyTheme();

// ---------- profile & backend ----------
$('#saveProfile').onclick = async () => {
  const profile = { name: $('#playerName').value || 'Player', lang: $('#langSelect').value || 'en-IN' };
  localStorage.setItem('ps_profile', JSON.stringify(profile));
  try {
    await fetch(`${BACKEND()}/api/user/upsert`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ name: profile.name })
    });
  } catch {}
  alert('Profile saved!');
};
$('#saveBackend').onclick = () => {
  const url = $('#backendUrl').value || 'http://localhost:8000';
  localStorage.setItem('ps_backend', url);
  alert('Backend URL saved: ' + url);
};
(function init(){
  const p = JSON.parse(localStorage.getItem('ps_profile')||'{}');
  if(p.name) $('#playerName').value = p.name;
  if(p.lang) $('#langSelect').value = p.lang;
  $('#backendUrl').value = BACKEND();
})();

// ---------- Avatar ----------
const Avatar = (()=>{
  const el = $('#coachAvatar');
  let energy = 5;
  function setState(state){
    if (el) el.dataset.state = state;
  }
  function setEnergy(level){
    energy = Math.max(1, Math.min(9, level|0));
    if (el) el.dataset.energy = String(energy);
  }
  function celebrate(){ setState('celebrate'); setTimeout(()=>setState('idle'), 1000); }
  function sad(){ setState('sad'); setTimeout(()=>setState('idle'), 1000); }
  function listen(){ setState('listening'); }
  function breathe(){ setState('breathe'); setTimeout(()=>setState('idle'), 1500); }
  function point(){ setState('point'); setTimeout(()=>setState('idle'), 800); }
  function wink(){ setState('wink'); setTimeout(()=>setState('idle'), 700); }
  function shake(){ setState('shake'); setTimeout(()=>setState('idle'), 700); }
  return { setState, setEnergy, celebrate, sad, listen, breathe, point, wink, shake };
})();

// ---------- speech recognition + WAV recorder ----------
let recog=null, recording=false, interimText="", transcript="";
function setupRecognition(lang='en-IN'){
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if(!SR){ alert('Use Chrome for speech recognition.'); return null; }
  const r = new SR(); r.lang=lang; r.interimResults=true; r.continuous=true;
  r.onresult=(e)=>{
    interimText="";
    for(let i=e.resultIndex;i<e.results.length;i++){
      const res=e.results[i]; const text=res[0].transcript.trim();
      if(res.isFinal){ transcript += (transcript?' ':'') + text; window.dispatchEvent(new CustomEvent('speech-final',{detail:{text}})); }
      else interimText += " "+text;
    }
  };
  r.onend=()=>{ if(recording){ try{ r.start(); }catch{} } };
  return r;
}
const Recorder = {
  ctx:null, stream:null, proc:null, source:null, buffers:[], sampleRate:44100, analyser:null, data:null, startedAt:0,
  async start(){
    this.ctx = new (window.AudioContext||window.webkitAudioContext)({sampleRate:44100});
    this.sampleRate = this.ctx.sampleRate;
    this.stream = await navigator.mediaDevices.getUserMedia({audio:true});
    this.source = this.ctx.createMediaStreamSource(this.stream);
    this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize=1024; this.data=new Uint8Array(this.analyser.frequencyBinCount);
    this.source.connect(this.analyser);
    this.proc = this.ctx.createScriptProcessor(4096,1,1);
    this.source.connect(this.proc); this.proc.connect(this.ctx.destination);
    this.buffers=[]; this.startedAt=performance.now();
    this.proc.onaudioprocess=(e)=>{ this.buffers.push(new Float32Array(e.inputBuffer.getChannelData(0))); };
  },
  level(){
    if(!this.analyser) return 0; this.analyser.getByteTimeDomainData(this.data);
    let sum=0; for(let i=0;i<this.data.length;i++){ const v=(this.data[i]-128)/128; sum+=v*v; } return Math.sqrt(sum/this.data.length);
  },
  async exportWAV(){
    const chunks=this.buffers, sampleRate=this.sampleRate;
    const length = chunks.reduce((a,b)=>a+b.length,0);
    const buffer = new ArrayBuffer(44 + length*2); const view = new DataView(buffer);
    const writeStr=(o,s)=>{ for(let i=0;i<s.length;i++) view.setUint8(o+i,s.charCodeAt(i)); };
    const floatTo16=(offset,input)=>{ for(let i=0;i<input.length;i++,offset+=2){ let s=Math.max(-1,Math.min(1,input[i])); view.setInt16(offset, s<0?s*0x8000:s*0x7FFF, true);} return offset; };
    writeStr(0,'RIFF'); view.setUint32(4, 36 + length*2, true);
    writeStr(8,'WAVE'); writeStr(12,'fmt '); view.setUint32(16, 16, true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    writeStr(24, sampleRate, true); view.setUint32(28, sampleRate*2, true); view.setUint16(32,2,true); view.setUint16(34,16,true);
    writeStr(36,'data'); view.setUint32(40,length*2,true);
    let off=44; for(const c of chunks){ off=floatTo16(off,c); } 
    return new Blob([buffer], {type:'audio/wav'});
  },
  async stop({preserve=true}={}){
    if(this.proc){this.proc.disconnect(); this.proc.onaudioprocess=null;}
    if(this.source) this.source.disconnect(); if(this.stream){this.stream.getTracks().forEach(t=>t.stop());}
    if(this.ctx && this.ctx.state!=='closed') await this.ctx.close();
    const wav = await this.exportWAV();
    if(!preserve){ this.buffers=[]; this.ctx=this.stream=this.proc=this.source=this.analyser=null; }
    return wav;
  },
  segment(startMs, endMs){
    const sr=this.sampleRate;
    const all = this.buffers.reduce((a,b)=>{ const out=new Float32Array(a.length+b.length); out.set(a,0); out.set(b,a.length); return out; }, new Float32Array());
    const s = Math.max(0, Math.floor(startMs/1000*sr));
    const e = Math.min(all.length, Math.floor(endMs/1000*sr));
    const slice = all.slice(s,e);
    const length=slice.length;
    const buf=new ArrayBuffer(44 + length*2); const view=new DataView(buf);
    const writeStr=(o,s)=>{ for(let i=0;i<s.length;i++) view.setUint8(o+i,s.charCodeAt(i)); };
    const floatTo16=(offset,input)=>{ for(let i=0;i<input.length;i++,offset+=2){ let x=Math.max(-1,Math.min(1,input[i])); view.setInt16(offset, x<0?x*0x8000:x*0x7FFF, true);} return offset; };
    writeStr(0,'RIFF'); view.setUint32(4, 36 + length*2, true);
    writeStr(8,'WAVE'); writeStr(12,'fmt '); view.setUint32(16,16,true); view.setUint16(20,1,true); view.setUint16(22,1,true);
    writeStr(24,sr,true); view.setUint32(28,sr*2,true); view.setUint16(32,2,true); view.setUint16(34,16,true);
    writeStr(36,'data'); view.setUint32(40,length*2,true);
    let off=44;
    for(let i=0;i<slice.length;i++,off+=2){ let x=Math.max(-1,Math.min(1,slice[i])); view.setInt16(off, x<0?x*0x8000:x*0x7FFF, true); }
    return new Blob([buf], {type:'audio/wav'});
  },
  clear(){ this.buffers=[]; this.ctx=this.stream=this.proc=this.source=this.analyser=null; }
};

// ---------- local history + DB dashboard ----------
function addLocal(entry){
  const hist = JSON.parse(localStorage.getItem('ps_history')||'[]');
  hist.unshift({...entry, ts:new Date().toISOString()});
  localStorage.setItem('ps_history', JSON.stringify(hist));
}
function renderHistoryTable(items){
  if(!items.length){ $('#history').innerHTML='<p>No sessions yet.</p>'; return; }
  const rows = items.map((s,i)=>`<tr><td>${i+1}</td><td>${s.game}</td><td>${new Date(s.ts||s.created_at).toLocaleString()}</td><td>${s.summary||s.tips?.slice(0,80)||''}</td></tr>`).join('');
  $('#history').innerHTML = `<table class="table"><thead><tr><th>#</th><th>Game</th><th>Time</th><th>Summary</th></tr></thead><tbody>${rows}</tbody></table>`;
}
async function fetchHistory(){
  const name = (JSON.parse(localStorage.getItem('ps_profile')||'{}').name)||'';
  if(!name) { renderHistoryTable(JSON.parse(localStorage.getItem('ps_history')||'[]')); return; }
  try{
    const r = await fetch(`${BACKEND()}/api/history?player=${encodeURIComponent(name)}&limit=50`);
    const data = await r.json();
    renderHistoryTable(data.items||[]);
    const r2 = await fetch(`${BACKEND()}/api/analytics/user_summary?player=${encodeURIComponent(name)}`);
    const stats = await r2.json();
    drawDashChart(stats.games || {});
  }catch{
    renderHistoryTable(JSON.parse(localStorage.getItem('ps_history')||'[]'));
  }
}
$('#refreshHistory').onclick = fetchHistory;
$('#exportData').onclick = () => {
  const data = { profile: JSON.parse(localStorage.getItem('ps_profile')||'{}'),
                 history: JSON.parse(localStorage.getItem('ps_history')||'[]') };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const a=document.createElement('a'); a.href=url; a.download='speaking_local_history.json'; a.click();
  setTimeout(()=>URL.revokeObjectURL(url), 1500);
};
$('#clearData').onclick=()=>{ if(confirm('Clear local history?')){ localStorage.removeItem('ps_history'); fetchHistory(); } };

// ---------- Coaching renderer ----------
function renderCoaching({containerTips, containerAI, tipsText, metrics, summary, next, focusAreas}) {
  const chips = [];
  if(metrics?.wpm!=null) chips.push(`<span class="chip">WPM: ${metrics.wpm}</span>`);
  if(metrics?.pause_ratio!=null) chips.push(`<span class="chip">Pause: ${metrics.pause_ratio}%</span>`);
  if(metrics?.target_mood) chips.push(`<span class="chip">Mood: ${metrics.target_mood}</span>`);
  if(metrics?.response_time_avg!=null) chips.push(`<span class="chip">Avg RT: ${metrics.response_time_avg}s</span>`);
  if(metrics?.response_time_p90!=null) chips.push(`<span class="chip">p90 RT: ${metrics.response_time_p90}s</span>`);
  if(metrics?.coherence_score!=null) chips.push(`<span class="chip">Coherence: ${metrics.coherence_score}</span>`);

  const bullets = (tipsText||'')
    .split('\n').map(s=>s.trim()).filter(Boolean).slice(0,4)
    .map(s=>`<li>${s.replace(/^[-*•]\s?/, '')}</li>`).join('');

  const focusChips = (focusAreas||'')
    .split('\n').map(x=>x.trim()).filter(Boolean).slice(0,3)
    .map(s=>`<span class="chip">${s}</span>`).join(' ');

  const tipsHTML = `
    <div class="coach">
      <h4>Coaching Tips</h4>
      <ul>${bullets || '<li>Speak in short sentences. Pause to think.</li>'}</ul>
    </div>`;
  const aiHTML = `
    <div class="coach">
      <div class="chips">${chips.join(' ')}</div>
      <div class="smallmuted"><b>Summary:</b> ${summary||''}</div>
      <div><b>${next||''}</b></div>
      <div class="chips">${focusChips}</div>
    </div>`;
  document.getElementById(containerTips).innerHTML = tipsHTML;
  document.getElementById(containerAI).innerHTML = aiHTML;
}

// ---------- countdown ring ----------
function setRingProgress(elArc, frac){
  const pct = Math.max(0, Math.min(1, frac))*100;
  elArc.setAttribute('stroke-dasharray', `${pct},100`);
}

// ---------- GAME 1: Rapid Fire ----------
let analogies = ["Success is like —","Business is like —","Chess is like —","Love is like —","Learning is like —","The future is like —"];
let g1={idx:0,total:10,seconds:5,responses:[],timer:null,roundActive:false,promptStarts:[],roundStart:0};
$('#g1GenPrompts').onclick = async ()=>{
  try{
    const r = await fetch(`${BACKEND()}/api/generate/analogy_prompts`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({count:10})});
    const data = await r.json(); 
    let lines = (data.prompts||[]).map(x=>String(x).trim()).filter(x=>/is like|—/.test(x));
    if(lines.length){ analogies = lines; alert('AI prompts loaded!'); }
  }catch{ alert('Using default prompts.'); }
};
$('#g1Start').onclick = async ()=>{
  const p = JSON.parse(localStorage.getItem('ps_profile')||'{}');
  recog = setupRecognition(p.lang||'en-IN'); if(!recog) return; transcript=""; Avatar.listen();
  recording = true;
  await Recorder.start(); try{recog.start();}catch{}
  g1.total=parseInt($('#g1Count').value||10); g1.seconds=parseInt($('#g1Seconds').value||5);
  g1.idx=0; g1.responses=[]; g1.promptStarts=[]; g1.roundActive=true; $('#g1Summary').hidden=true;
  g1.roundStart = performance.now();
  nextG1();
};
$('#g1Stop').onclick = endG1;
function nextG1(){
  if(g1.idx>=g1.total) return endG1();
  const prompt = analogies[g1.idx%analogies.length];
  $('#g1Prompt').textContent=prompt; $('#g1Prog').textContent=`${g1.idx+1}/${g1.total}`; $('#g1Flash').className='';
  const endAt=performance.now()+g1.seconds*1000;
  const start=performance.now(); g1.promptStarts.push(start - g1.roundStart);
  const arc = $('#g1Arc');
  const tick=()=>{
    const now=performance.now(); const left=Math.max(0,endAt-now);
    $('#g1Timer').textContent=(left/1000).toFixed(1);
    const frac = left/(g1.seconds*1000); setRingProgress(arc, frac);
    if(left<=0){ g1.idx++; setTimeout(nextG1,150); return; }
    g1.timer=requestAnimationFrame(tick);
  };
  cancelAnimationFrame(g1.timer); g1.timer=requestAnimationFrame(tick);
}
window.addEventListener('speech-final',(e)=>{
  if(!g1.roundActive && !g3.running) return;
  const now = performance.now();
  if(g1.roundActive){
    const start = g1.roundStart + (g1.promptStarts[g1.promptStarts.length-1]||0);
    const delta=(now - start)/1000;
    const energy=Recorder.level(); const text=e.detail.text;
    const ontime = delta <= g1.seconds;
    g1.responses.push({text, time:delta, energy, late: !ontime});
    $('#g1Flash').className = ontime ? 'green' : 'red';
    if(ontime) Avatar.celebrate(); else Avatar.sad();
  }
});
async function endG1(){
  if(!g1.roundActive) return; g1.roundActive=false; cancelAnimationFrame(g1.timer); recording=false;
  if(recog){ try{recog.stop();}catch{} } const wav = await Recorder.stop({preserve:true});

  const spoken = g1.responses.filter(r=>!r.late && r.text).length, rate=Math.round(100*spoken/Math.max(1,g1.total));
  const avgTime = g1.responses.length ? (g1.responses.reduce((a,b)=>a+b.time,0)/g1.responses.length).toFixed(2) : '0';
  const avgEnergy = g1.responses.length ? (g1.responses.reduce((a,b)=>a+b.energy,0)/g1.responses.length).toFixed(2) : '0';
  const stats=`Completed: ${spoken}/${g1.total} • Response rate: ${rate}% • Avg time: ${avgTime}s • Avg energy: ${avgEnergy}`;
  $('#g1Stats').textContent=stats; $('#g1Summary').hidden=false; addLocal({game:'Rapid Fire', summary:stats});

  const mkClip = (label, startIdx)=>{
    if(startIdx<0 || startIdx>=g1.promptStarts.length) return '';
    const s = g1.promptStarts[startIdx]; const e = s + g1.seconds*1000 + 300;
    const blob = Recorder.segment(s, e);
    const url = URL.createObjectURL(blob);
    return `<div class="pill">${label}</div><audio controls src="${url}" style="display:block;width:100%"></audio>`;
  };

  try{
    $('#g1AI').innerHTML='<span class="pill">Analyzing with AI…</span>';
    const payload={ player:(JSON.parse(localStorage.getItem('ps_profile')||'{}').name||'Player'), prompts:analogies.slice(0,g1.total), responses:g1.responses, transcript, prompt_starts:g1.promptStarts, prompt_len_sec:g1.seconds };
    const fd=new FormData(); fd.append('payload', JSON.stringify(payload)); fd.append('audio', wav, 'round.wav');
    const r = await fetch(`${BACKEND()}/api/analyze/g1_full`, {method:'POST', body:fd}); const data = await r.json();

    renderCoaching({
      containerTips: 'g1Tips',
      containerAI: 'g1AI',
      tipsText: data.tips||'',
      metrics: data.metrics||{},
      summary: data.summary||'',
      next: data.next_challenge||'',
      focusAreas: data.focus_areas||''
    });

    const m=data.metrics||{};
    $('#g1BestClip').innerHTML = mkClip('Best Moment', m.best_idx ?? -1);
    $('#g1WorstClip').innerHTML = mkClip('Tough Moment', m.worst_idx ?? -1);
    $('#g1Stuck').innerHTML = (m.stuck_idx != null && m.stuck_idx >=0) ? `<div class="pill">Stuck on: "${analogies[m.stuck_idx%analogies.length]}"</div>` : '';

    if(m.response_rate >= 85 && Number(avgTime) <= 2.5){
      $('#g1Seconds').value = Math.max(2, g1.seconds-1);
      $('#g1Count').value = Math.min(50, g1.total+5);
    }else if(m.response_rate < 60){
      $('#g1Seconds').value = Math.min(8, g1.seconds+1);
    }

    await fetch(`${BACKEND()}/api/session/save`, {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ player: payload.player, game:'Rapid Fire', metrics:data.metrics||{}, tips:data.tips||'', summary:data.summary||'', next_challenge: data.next_challenge||'' }) });
  }catch(e){ console.warn(e); }
  finally { Recorder.clear(); Avatar.setState('idle'); }
}
$('#g1Retry').onclick=()=>$('#g1Start').click();

// ---------- GAME 2: The Conductor ----------
function fmt(ms){ const s=Math.round(ms/1000); const m=Math.floor(s/60); const r=s%60; return `${String(m).padStart(2,'0')}:${String(r).padStart(2,'0')}`; }
let g2={topic:'', minutes:2, changes:6, energy:5, running:false, endAt:0, lastChangeAt:0, hits:0, timeline:[], responseTimes:[], matched:false, trace:[], chart:null};
$('#g2Start').onclick = async ()=>{
  const p = JSON.parse(localStorage.getItem('ps_profile')||'{}');
  recog=setupRecognition(p.lang||'en-IN'); if(!recog) return; transcript="";
  recording = true;
  await Recorder.start(); try{recog.start();}catch{}
  g2.topic=$('#g2Topic').value||''; g2.minutes=parseInt($('#g2Minutes').value||2); g2.changes=parseInt($('#g2Changes').value||6);
  g2.running=true; g2.timeline=[]; g2.hits=0; g2.responseTimes=[]; g2.matched=false; g2.trace=[];
  $('#g2TopicLive').textContent=g2.topic;
  g2.endAt=performance.now()+g2.minutes*60*1000; g2.lastChangeAt=performance.now(); changeEnergy(); tickG2();
};
$('#g2Stop').onclick=endG2;
function labelMood(t){ return t<=3?'Calm':(t<=6?'Neutral':'Passionate'); }
function changeEnergy(){
  g2.energy=1+Math.floor(Math.random()*9);
  g2.timeline.push({t:performance.now(), target:g2.energy});
  g2.matched=false;
  $('#g2Energy').textContent=g2.energy;
  $('#g2Mood').textContent=labelMood(g2.energy);
  $('#g2Breathe').hidden = Math.random()>=0.25;
  Avatar.setEnergy(g2.energy); Avatar.point();
}
function tickG2(){
  const left=Math.max(0, g2.endAt - performance.now());
  $('#g2TimeLeft').textContent = fmt(left);
  const lvl = Math.min(1, Recorder.level()*4);
  $('#g2MeterBar').style.width = `${Math.round(lvl*100)}%`;
  g2.trace.push(lvl);

  const band = lvl<0.33?1: (lvl<0.66?2:3);
  const targetBand = g2.energy<=3?1: (g2.energy<=6?2:3);
  if(band===targetBand){
    g2.hits++;
    if(!g2.matched){
      g2.matched=true;
      g2.responseTimes.push((performance.now()-g2.lastChangeAt)/1000);
      Avatar.celebrate();
    }
  }
  if(!$('#g2Breathe').hidden){ Avatar.breathe(); }

  if(performance.now()-g2.lastChangeAt > (15000+Math.random()*15000)){
    changeEnergy(); g2.lastChangeAt=performance.now();
  }
  if(left<=0){ endG2(); return; }
  requestAnimationFrame(tickG2);
}
async function endG2(){
  if(!g2.running) return; g2.running=false; if(recog){try{recog.stop();}catch{}} const wav=await Recorder.stop({preserve:false}); recording=false;
  const totalTicksApprox = Math.max(1, g2.minutes*60*60/10); const acc=Math.min(100, Math.round(100*g2.hits/totalTicksApprox));
  const avgRT = g2.responseTimes.length? (g2.responseTimes.reduce((a,b)=>a+b,0)/g2.responseTimes.length).toFixed(2):'–';
  const stats=`Energy transitions: ${g2.timeline.length} • Match accuracy: ${acc}% • Avg response: ${avgRT}s`;
  $('#g2Stats').textContent=stats; $('#g2Summary').hidden=false; addLocal({game:'The Conductor', summary:stats});

  try{
    $('#g2AI').innerHTML='<span class="pill">Analyzing with AI…</span>';
    const payload={ player:(JSON.parse(localStorage.getItem('ps_profile')||'{}').name||'Player'), topic:g2.topic, energy_targets:g2.timeline.map(x=>x.target), response_times:g2.responseTimes, energy_match_accuracy: acc, transcript };
    const fd=new FormData(); fd.append('payload', JSON.stringify(payload)); fd.append('audio', wav, 'round.wav');
    const r = await fetch(`${BACKEND()}/api/analyze/g2_full`, {method:'POST', body:fd}); const data = await r.json();

    renderCoaching({
      containerTips: 'g2Tips',
      containerAI: 'g2AI',
      tipsText: data.tips||'',
      metrics: data.metrics||{},
      summary: data.summary||'',
      next: data.next_challenge||'',
      focusAreas: data.focus_areas||''
    });

    $('#g2Next').innerHTML = (data.next_challenge||'').replace(/^Next:\s*/,'<span class="pill">Next:</span> ');

    await fetch(`${BACKEND()}/api/session/save`, {method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ player: payload.player, game:'The Conductor', metrics:data.metrics||{}, tips:data.tips||'', summary:data.summary||'', next_challenge: data.next_challenge||'' }) });
  }catch(e){ console.warn(e); }
  finally { Avatar.setState('idle'); }
}
$('#g2Retry').onclick=()=>$('#g2Start').click();

// ---------- GAME 3: Triple Step ----------
let g3={topic:'', minutes:2, drop:25, running:false, endAt:0, nextDropAt:0, words:[], idx:-1, integrated:0, statuses:[],
  // NEW tracking
  integrationEvents: [], startTs: 0
};
$('#g3Gen').onclick = async ()=>{
  const topic = $('#g3Topic').value||'Innovation in technology';
  const fd = new FormData(); fd.append('topic', topic); fd.append('count', '6');
  try{
    const r = await fetch(`${BACKEND()}/api/generate/words`, {method:'POST', body:fd});
    const data = await r.json();
    $('#g3Words').value = (data.words||[]).join(',');
    initWordPanel(data.words||[]);
  }catch{}
};
function initWordPanel(words){
  const panel = $('#g3WordList'); panel.innerHTML='';
  g3.statuses = words.map(w=>({word:w, used:false}));
  for(const w of words){
    const div = document.createElement('div');
    div.className='chip word-chip'; div.dataset.word=w.toLowerCase();
    div.textContent=w; panel.appendChild(div);
  }
}
$('#g3Start').onclick = async ()=>{
  const p = JSON.parse(localStorage.getItem('ps_profile')||'{}');
  recog=setupRecognition(p.lang||'en-IN'); if(!recog) return; transcript="";
  recording = true;
  await Recorder.start(); try{recog.start();}catch{}
  g3.topic=$('#g3Topic').value||''; g3.minutes=parseInt($('#g3Minutes').value||2); g3.drop=parseInt($('#g3Drop').value||25);
  g3.running=true; g3.endAt=performance.now()+g3.minutes*60*1000; g3.nextDropAt=performance.now();
  g3.startTs = performance.now();
  g3.integrationEvents = [];
  g3.words = $('#g3Words').value.split(',').map(s=>s.trim()).filter(Boolean);
  initWordPanel(g3.words);
  $('#g3TopicLive').textContent=g3.topic; $('#g3Count').textContent='0'; $('#g3Word').textContent='—';
  tickG3();
};
$('#g3Stop').onclick=endG3;
function tickG3(){
  const now = performance.now();
  $('#g3TimeLeft').textContent = fmt(Math.max(0, g3.endAt-now));
  if(now >= g3.nextDropAt){
    g3.idx = (g3.idx+1) % g3.words.length;
    const w = g3.words[g3.idx];
    $('#g3Word').textContent = w.toUpperCase();
    $$('.word-chip').forEach(c=>c.classList.toggle('active', c.dataset.word===w.toLowerCase()));
    Avatar.point();
    g3.nextDropAt = now + g3.drop*1000;
  }
  if(now < g3.endAt){ requestAnimationFrame(tickG3); } else { endG3(); }
}
// capture integrations
window.addEventListener('speech-final',(e)=>{
  if(!g3.running) return;
  const said = e.detail.text.toLowerCase();
  const current = (g3.words[g3.idx]||'').toLowerCase();
  if(current && said.includes(current) && !g3.statuses[g3.idx].used){
    g3.statuses[g3.idx].used = true;
    g3.integrated++; $('#g3Count').textContent = String(g3.integrated);
    const chip = $(`.word-chip[data-word="${current}"]`); if(chip){ chip.classList.remove('active'); chip.classList.add('done'); }
    // record event timestamp relative to start of recording
    g3.integrationEvents.push({ idx: g3.idx, t_ms: Math.max(0, performance.now() - g3.startTs) });
    Avatar.wink();
  }
});
async function endG3(){
  if(!g3.running) return; g3.running=false; if(recog){try{recog.stop();}catch{}} const wav=await Recorder.stop({preserve:false}); recording=false;
  const missed = g3.statuses.filter(s=>!s.used).map(s=>s.word);
  const stats=`Integrated: ${g3.integrated}/${g3.words.length} • Missed: ${missed.join(', ')||'None'}`;
  $('#g3Stats').textContent = stats; $('#g3Summary').hidden=false; addLocal({game:'Triple Step', summary:stats});

  try{
    $('#g3AI').innerHTML='<span class="pill">Analyzing with AI…</span>';
    const payload={
      player:(JSON.parse(localStorage.getItem('ps_profile')||'{}').name||'Player'),
      topic:g3.topic,
      words:g3.words,
      integrated:g3.integrated,
      missed_words: missed,
      transcript,
      integration_events: g3.integrationEvents
    };
    const fd=new FormData(); 
    fd.append('payload', JSON.stringify(payload)); 
    fd.append('audio', wav, 'round.wav');

    const r = await fetch(`${BACKEND()}/api/analyze/g3_full`, {method:'POST', body:fd}); 
    const data = await r.json();

    renderCoaching({
      containerTips: 'g3Tips',
      containerAI: 'g3AI',
      tipsText: data.tips||'',
      metrics: data.metrics||{},
      summary: data.summary||'',
      next: data.next_challenge||'',
      focusAreas: data.focus_areas||''
    });

    // render audio clips
    const clips = (data.metrics && data.metrics.integration_clips) || [];
    const html = clips.map((u,i)=>`<div class="pill">Integration ${i+1}</div><audio controls src="${u}" style="width:100%"></audio>`).join('');
    const clipsBox = document.getElementById('g3Clips');
    if (clipsBox) clipsBox.innerHTML = html;

    await fetch(`${BACKEND()}/api/session/save`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ 
        player: payload.player, 
        game:'Triple Step', 
        metrics:data.metrics||{}, 
        tips:data.tips||'', 
        summary:data.summary||'', 
        next_challenge: data.next_challenge||'' 
      })
    });
  }catch(e){ console.warn(e); }
  finally { Avatar.setState('idle'); }
}
$('#g3Retry').onclick=()=>$('#g3Start').click();

// ---------- Dashboard ----------
function drawDashChart(games){
  const ctx = document.getElementById('dashChart').getContext('2d');
  const data = {labels:[], datasets:[]};
  const addSeries=(label, key)=>{
    const pts=[]; const times=[];
    Object.values(games).forEach(arr=>{
      arr.forEach(it=>{ if(it[key]!=null){ pts.push(it[key]); times.push(new Date(it.t)); } });
    });
    if(pts.length){
      data.labels = times.map(t=>t.toLocaleString());
      data.datasets.push({label, data: pts, fill:false});
    }
  };
  addSeries('Flow', 'flow_score');
  addSeries('Energy', 'energy_score');
  addSeries('Smoothness', 'smoothness_score');
  addSeries('Coherence', 'coherence_score');
  if(window._dashChart) window._dashChart.destroy();
  window._dashChart = new Chart(ctx, { type:'line', data, options:{ responsive:true, plugins:{legend:{position:'bottom'}} } });
}

// -------- Utilities ---------
function sanitizeHeading(s){ return String(s||'').replace(/^\*+|\*+$/g,''); }
