const $=id=>document.getElementById(id);
let activeStem=null,pollTimer=null,autoRunning=false;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),2800)}
async function api(url,options={}){const response=await fetch(url,options);const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Request failed");return data}
$("refresh").addEventListener("click",refresh);
$("hfDownloadBtn").addEventListener("click",downloadHuggingFace);
async function refreshHuggingFace(){
  try{
    const r=await api("/api/hf/files");
    $("hfCount").textContent=r.downloaded+" / "+r.total+" files present";
    $("hfStatus").textContent=r.total+" MP3/SRT files found in nobies/myaudio.";
    $("hfDownloadBtn").disabled=!r.total||autoRunning;
  }catch(e){
    $("hfCount").textContent="Unavailable";
    $("hfStatus").textContent=e.message;
    $("hfDownloadBtn").disabled=false;
  }
}
function renderProgress(task){
  autoRunning=!!task.running;
  const wrap=$("autoProgress"),fill=$("progressFill"),bar=$("progressBar");
  wrap.hidden=task.phase==="idle";
  const percent=Math.max(0,Math.min(100,Number(task.percent)||0));
  fill.style.width=percent+"%";
  bar.setAttribute("aria-valuenow",String(percent));
  $("progressPercent").textContent=percent+"%";
  $("progressStage").textContent=task.phase==="downloading"?"Downloading source files":task.phase==="processing"?"Creating WAV clips":task.phase==="complete"?"Completed":task.phase==="complete_with_errors"?"Completed with warnings":task.phase==="error"?"Stopped":"Preparing";
  $("progressMessage").textContent=task.message+(task.current?" · "+task.current:"")+(task.error?" · "+task.error:"");
  $("hfDownloadBtn").disabled=!!task.running;
  $("hfDownloadBtn").textContent=task.running?"Working…":(task.phase==="complete"||task.phase==="complete_with_errors")?"Run again":"Download & process all";
  if(task.phase==="complete"||task.phase==="complete_with_errors"){$("hfCount").textContent="Ready";refresh()}
  if(task.phase==="error"||task.phase==="complete_with_errors")toast(task.error||task.message);
}
async function refreshAutoStatus(){
  try{
    const task=await api("/api/auto/status");
    renderProgress(task);
    if(task.running&&!pollTimer)pollTimer=setInterval(refreshAutoStatus,900);
    if(!task.running&&pollTimer){clearInterval(pollTimer);pollTimer=null;refresh();refreshHuggingFace()}
  }catch(e){$("hfStatus").textContent=e.message}
}
async function downloadHuggingFace(){
  const button=$("hfDownloadBtn");
  autoRunning=true;button.disabled=true;button.textContent="Starting…";
  try{
    await api("/api/auto/start",{method:"POST"});
    $("autoProgress").hidden=false;
    refreshAutoStatus();
    if(!pollTimer)pollTimer=setInterval(refreshAutoStatus,900);
  }catch(e){autoRunning=false;button.disabled=false;button.textContent="Download & process all";toast(e.message)}
}
async function refresh(){try{const r=await api("/api/status");renderJobs(r.jobs)}catch(e){toast(e.message)}}
function renderJobs(jobs){$("pairCount").textContent=jobs.length+" recordings";const root=$("jobs");if(!jobs.length){root.innerHTML='<div class="empty">No recordings yet. Download the dataset from Hugging Face above.</div>';return}root.innerHTML="";for(const job of jobs){const el=document.createElement("div");el.className="job";const info=document.createElement("div");const name=document.createElement("div");name.className="jobname";name.textContent=job.stem;const meta=document.createElement("div");meta.className="jobmeta";meta.textContent=(job.srt?"MP3 + SRT matched":"Missing matching SRT")+" · "+(job.processed?job.count+" clips · "+job.verified+" verified":"Not processed");info.append(name,meta);const buttons=document.createElement("div");buttons.className="jobbuttons";const state=document.createElement("div");state.className="jobmeta";state.textContent=job.processed?"WAV clips ready":job.ready?"Waiting for automatic processing":"Missing matching SRT";const review=document.createElement("button");review.textContent="Review clips";review.disabled=!job.processed;review.addEventListener("click",()=>loadClips(job.stem));buttons.append(review);info.append(state);el.append(info,buttons);root.append(el)}}
async function loadClips(stem){try{const data=await api("/api/clips/"+encodeURIComponent(stem));activeStem=stem;$("clipsPanel").hidden=false;$("clipTitle").textContent="Review · "+stem;renderClips(data);$("clipsPanel").scrollIntoView({behavior:"smooth",block:"start"})}catch(e){toast(e.message)}}
function renderClips(data){const root=$("clips");root.innerHTML="";const segments=data.segments||[];const verified=segments.filter(s=>s.state==="verified").length;$("clipStats").textContent=verified+" / "+segments.length+" verified";for(const s of segments){const card=document.createElement("div");card.className="clip";const top=document.createElement("div");top.className="cliptop";const id=document.createElement("span");id.textContent="#"+s.id;const time=document.createElement("span");time.textContent=s.start.toFixed(2)+"s → "+s.end.toFixed(2)+"s";top.append(id,time);const text=document.createElement("div");text.className="cliptext";text.textContent=s.text;const audio=document.createElement("audio");audio.controls=true;audio.preload="none";audio.src="/api/wav/"+encodeURIComponent(activeStem)+"/"+encodeURIComponent(s.wav);const verify=document.createElement("button");verify.className="verify"+(s.state==="verified"?" done":"");verify.textContent=s.state==="verified"?"✓ Verified · undo":"Mark as verified";verify.addEventListener("click",async()=>{verify.disabled=true;try{const next=s.state==="verified"?"pending":"verified";await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+s.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({state:next})});s.state=next;renderClips(data)}catch(e){toast(e.message)}finally{verify.disabled=false}});card.append(top,text,audio,verify);root.append(card)}}
refresh();refreshHuggingFace();refreshAutoStatus();
