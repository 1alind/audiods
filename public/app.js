const $=id=>document.getElementById(id);
let activeStem=null,pollTimer=null,autoRunning=false;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),2800)}
async function api(url,options={}){const response=await fetch(url,options);const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Request failed");return data}
$("refresh").addEventListener("click",refresh);
$("dashboardRefresh").addEventListener("click",refreshDashboard);
$("saveSpeaker").addEventListener("click",saveSpeaker);
$("validateDataset").addEventListener("click",validateDataset);
$("hfDownloadBtn").addEventListener("click",downloadHuggingFace);
$("uploadVerifiedBtn").addEventListener("click",uploadVerified);
async function refreshHfUploadStatus(){
  try{const s=await api("/api/hf/status");
    $("hfUploadStatus").textContent=s.configured?`${s.verified} verified clips ready · destination ${s.repo}/verified_clips`:`${s.verified} verified clips · set HF_TOKEN in Termux to enable uploads`;
    $("uploadVerifiedBtn").disabled=!s.configured||!s.verified;
    $("uploadVerifiedBtn").textContent="Upload verified clips ("+s.verified+")";
  }catch(e){$("hfUploadStatus").textContent=e.message}
}
async function uploadVerified(){const button=$("uploadVerifiedBtn");button.disabled=true;button.textContent="Uploading…";
  try{const r=await api("/api/hf/upload",{method:"POST"});toast(`Uploaded ${r.uploaded} verified clips to ${r.repo}/${r.folder}`);$("hfUploadStatus").textContent=`Uploaded ${r.uploaded} clips to ${r.repo}/${r.folder}`}
  catch(e){toast(e.message);$("hfUploadStatus").textContent=e.message}finally{refreshHfUploadStatus()}
}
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
async function refresh(){try{const r=await api("/api/status");renderJobs(r.jobs);refreshDashboard()}catch(e){toast(e.message)}}
async function refreshDashboard(){try{const d=await api("/api/dashboard");$("statVerified").textContent=d.verified;$("statHours").textContent=d.verified_hours+"h";$("statPending").textContent=d.pending;$("statSpeakers").textContent=d.speakers}catch(e){console.warn(e)}}
async function saveSpeaker(){if(!activeStem)return;const button=$("saveSpeaker");button.disabled=true;try{const r=await api("/api/recordings/"+encodeURIComponent(activeStem)+"/speaker",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({speaker_id:$("speakerId").value,language:$("languageCode").value})});$("speakerId").value=r.speaker_id;$("languageCode").value=r.language;toast("Speaker and language metadata saved.");refreshDashboard()}catch(e){toast(e.message)}finally{button.disabled=false}}
async function validateDataset(){const button=$("validateDataset"),status=$("validationStatus");button.disabled=true;button.textContent="Validating…";status.textContent="Checking verified WAV files and metadata";try{const r=await api("/api/validate");status.textContent=r.checked+"/"+r.verified+" checked · "+r.errors+" errors · "+r.warnings+" warnings";status.className="muted "+(r.errors?"validation-error":r.warnings?"validation-warning":"validation-good");if(r.issues.length){const details=r.issues.slice(0,8).map(x=>x.stem+" #"+x.id+": "+x.message).join(" | ");toast(details)}else toast("Dataset validation passed.")}catch(e){status.textContent=e.message;toast(e.message)}finally{button.disabled=false;button.textContent="Validate verified dataset"}}
function renderJobs(jobs){$("pairCount").textContent=jobs.length+" recordings";const root=$("jobs");if(!jobs.length){root.innerHTML='<div class="empty">No recordings yet. Download the dataset from Hugging Face above.</div>';return}root.innerHTML="";for(const job of jobs){const el=document.createElement("div");el.className="job";const info=document.createElement("div");const name=document.createElement("div");name.className="jobname";name.textContent=job.stem;const meta=document.createElement("div");meta.className="jobmeta";meta.textContent=(job.srt?"MP3 + SRT matched":"Missing matching SRT")+" · "+(job.processed?job.count+" clips · "+job.verified+" verified · "+job.pending+" to review":"Not processed");info.append(name,meta);const buttons=document.createElement("div");buttons.className="jobbuttons";const state=document.createElement("div");state.className="jobmeta";state.textContent=job.processed?"WAV clips ready":job.ready?"Waiting for automatic processing":"Missing matching SRT";const review=document.createElement("button");review.textContent="Review clips";review.disabled=!job.processed;review.addEventListener("click",()=>loadClips(job.stem));buttons.append(review);info.append(state);el.append(info,buttons);root.append(el)}}
async function loadClips(stem){try{const data=await api("/api/clips/"+encodeURIComponent(stem));activeStem=stem;$("clipsPanel").hidden=false;$("clipTitle").textContent="Review · "+stem;$("speakerId").value=data.speaker_id||"speaker_01";$("languageCode").value=data.language||"und";renderClips(data);$("clipsPanel").scrollIntoView({behavior:"smooth",block:"start"})}catch(e){toast(e.message)}}
function renderClips(data){
  const root=$("clips");root.innerHTML="";
  const segments=data.segments||[];
  $("clipStats").textContent=(data.verifiedCount||0)+" verified · "+segments.length+" awaiting review";
  if(!segments.length){const empty=document.createElement("div");empty.className="empty";empty.textContent="All clips in this recording have been reviewed. Verified clips are safely stored in the archive.";root.append(empty)}
  refreshHfUploadStatus();
  for(const s of segments){
    const card=document.createElement("div");card.className="clip";
    const top=document.createElement("div");top.className="cliptop";
    const id=document.createElement("strong");id.textContent="CLIP #"+s.id;
    const status=document.createElement("span");status.textContent=s.state==="verified"?"✓ VERIFIED":"NEEDS REVIEW";
    top.append(id,status);
    const audio=document.createElement("audio");audio.controls=true;audio.preload="none";
    audio.src="/api/wav/"+encodeURIComponent(activeStem)+"/"+encodeURIComponent(s.wav)+"?v="+encodeURIComponent(data.updated||"");
    const wave=document.createElement("canvas");wave.className="waveform";wave.height=64;wave.setAttribute("aria-label","Audio waveform");wave.title="Audio waveform";wave.style.width="100%";
    fetch("/api/waveform/"+encodeURIComponent(activeStem)+"/"+encodeURIComponent(s.wav)).then(r=>r.ok?r.json():Promise.reject()).then(w=>{const ctx=wave.getContext("2d"),width=wave.clientWidth||600;wave.width=width;ctx.clearRect(0,0,width,64);ctx.fillStyle="#d4f477";const step=width/w.peaks.length;w.peaks.forEach((p,i)=>{const h=Math.max(2,p*56);ctx.fillRect(i*step,32-h/2,Math.max(1,step-1),h)})}).catch(()=>{});
    const editor=document.createElement("div");editor.className="clip-editor";
    const startLabel=document.createElement("label");startLabel.textContent="Start (seconds)";
    const start=document.createElement("input");start.type="number";start.min="0";start.step="0.01";start.value=Number(s.start).toFixed(2);startLabel.append(start);
    const endLabel=document.createElement("label");endLabel.textContent="End (seconds)";
    const end=document.createElement("input");end.type="number";end.min="0";end.step="0.01";end.value=Number(s.end).toFixed(2);endLabel.append(end);
    const textLabel=document.createElement("label");textLabel.className="text-editor-label";textLabel.textContent="Subtitle text";
    const text=document.createElement("textarea");text.rows=2;text.maxLength=2000;text.value=s.text;textLabel.append(text);
    editor.append(startLabel,endLabel,textLabel);
    const actions=document.createElement("div");actions.className="clip-actions";
    const save=document.createElement("button");save.className="quiet";save.textContent="Save & regenerate WAV";
    const verify=document.createElement("button");verify.className="verify"+(s.state==="verified"?" done":"");
    verify.textContent=s.state==="verified"?"✓ Verified · undo":"Mark as verified";
    save.addEventListener("click",async()=>{
      save.disabled=true;save.textContent="Regenerating…";
      try{
        const result=await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+s.id+"/edit",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({start:Number(start.value),end:Number(end.value),text:text.value})});
        Object.assign(s,result.segment);data.updated=new Date().toISOString();
        toast("Saved. WAV regenerated. Review it again.");
        renderClips(data);refresh();
      }catch(e){toast(e.message);save.disabled=false;save.textContent="Save & regenerate WAV"}
    });
    verify.addEventListener("click",async()=>{
      verify.disabled=true;
      try{
        const next=s.state==="verified"?"pending":"verified";
        await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+s.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({state:next})});
        toast(next==="verified"?"Verified clip saved to archive.":"Clip returned to review queue.");await loadClips(activeStem);refresh();refreshHfUploadStatus();
      }catch(e){toast(e.message);verify.disabled=false}
    });
    const remove=document.createElement("button");remove.className="delete-clip";remove.textContent="Delete clip";
    remove.addEventListener("click",async()=>{if(!confirm("Delete clip #"+s.id+"? The original MP3/SRT will remain untouched."))return;
      remove.disabled=true;remove.textContent="Deleting…";
      try{await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+s.id,{method:"DELETE"});toast("Clip deleted.");await loadClips(activeStem);refresh();refreshHfUploadStatus()}
      catch(e){toast(e.message);remove.disabled=false;remove.textContent="Delete clip"}
    });
    const quality=document.createElement("button");quality.className="quiet";quality.textContent="Check audio quality";
    const report=document.createElement("div");report.className="quality-report";report.hidden=true;
    quality.addEventListener("click",async()=>{quality.disabled=true;quality.textContent="Analyzing…";try{const q=await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+s.id+"/quality");report.hidden=false;report.textContent=(q.status==="good"?"✓ No obvious issues detected.":"⚠ "+q.issues.join(" "))+ " Duration: "+q.duration.toFixed(2)+"s"+(q.mean_volume!==null?" · Mean: "+q.mean_volume+" dB":"")+(q.peak_volume!==null?" · Peak: "+q.peak_volume+" dB":"");report.className="quality-report "+q.status}catch(e){toast(e.message)}finally{quality.disabled=false;quality.textContent="Check audio quality"}});
    actions.append(save,verify,remove,quality);card.append(top,audio,wave,editor,actions,report);root.append(card);
  }
  const deleted=(data.deletedSegments||[]).filter(item=>item.id);
  const deletedWrap=$("deletedClips"),deletedList=$("deletedList");deletedList.innerHTML="";deletedWrap.hidden=!deleted.length;
  for(const item of deleted){const row=document.createElement("div");row.className="deleted-row";const label=document.createElement("span");label.textContent="Clip #"+item.id+" · "+String(item.text||"").slice(0,90);const restore=document.createElement("button");restore.className="quiet";restore.textContent="Restore";restore.addEventListener("click",async()=>{restore.disabled=true;try{await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+item.id+"/restore",{method:"POST"});toast("Clip restored. Review it again.");await loadClips(activeStem);refresh()}catch(e){toast(e.message);restore.disabled=false}});row.append(label,restore);deletedList.append(row)}
}
refresh();refreshDashboard();refreshHuggingFace();refreshAutoStatus();refreshHfUploadStatus();
