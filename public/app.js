const $=id=>document.getElementById(id);
let selected=[],activeStem=null;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),2800)}
async function api(url,options={}){const response=await fetch(url,options);const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Request failed");return data}
$("files").addEventListener("change",e=>{selected=[...e.target.files];$("uploadInfo").textContent=selected.length+" files selected";$("uploadBtn").disabled=!selected.length});
$("drop").addEventListener("dragover",e=>{e.preventDefault();$("drop").classList.add("drag")});
$("drop").addEventListener("dragleave",()=> $("drop").classList.remove("drag"));
$("drop").addEventListener("drop",e=>{e.preventDefault();$("drop").classList.remove("drag");selected=[...e.dataTransfer.files].filter(f=>/\.(mp3|srt)$/i.test(f.name));$("uploadInfo").textContent=selected.length+" supported files selected";$("uploadBtn").disabled=!selected.length});
$("uploadBtn").addEventListener("click",async()=>{if(!selected.length)return;const form=new FormData();selected.forEach(file=>form.append("files",file,file.name));$("uploadBtn").disabled=true;$("uploadBtn").textContent="Uploading…";try{const r=await api("/api/upload",{method:"POST",body:form});toast("Uploaded "+r.uploaded.length+" files");selected=[];$("files").value="";$("uploadInfo").textContent="Files stay on this device." ;await refresh()}catch(e){toast(e.message)}finally{$("uploadBtn").textContent="Upload files";$("uploadBtn").disabled=!selected.length}});
$("refresh").addEventListener("click",refresh);
$("hfDownloadBtn").addEventListener("click",downloadHuggingFace);
async function refreshHuggingFace(){
  try{
    const r=await api("/api/hf/files");
    $("hfCount").textContent=r.downloaded+" / "+r.total+" downloaded";
    $("hfStatus").textContent=r.total+" source files found. "+(r.total-r.downloaded)+" need downloading.";
    $("hfDownloadBtn").disabled=!r.total;
  }catch(e){
    $("hfCount").textContent="Unavailable";
    $("hfStatus").textContent=e.message;
  }
}
async function downloadHuggingFace(){
  const button=$("hfDownloadBtn");
  button.disabled=true;button.textContent="Downloading…";
  $("hfStatus").textContent="Downloading files from Hugging Face directly into Termux…";
  try{
    const r=await api("/api/hf/download",{method:"POST"});
    $("hfStatus").textContent="Downloaded "+r.downloaded.length+" · already present "+r.skipped.length+".";
    toast("Hugging Face download complete");
    await refresh();await refreshHuggingFace();
  }catch(e){$("hfStatus").textContent=e.message;toast(e.message)}
  finally{button.textContent="Download to device";button.disabled=false}
}
async function refresh(){try{const r=await api("/api/status");renderJobs(r.jobs)}catch(e){toast(e.message)}}
function renderJobs(jobs){$("pairCount").textContent=jobs.length+" recordings";const root=$("jobs");if(!jobs.length){root.innerHTML='<div class="empty">No recordings yet. Add MP3 and SRT files above.</div>';return}root.innerHTML="";for(const job of jobs){const el=document.createElement("div");el.className="job";const info=document.createElement("div");const name=document.createElement("div");name.className="jobname";name.textContent=job.stem;const meta=document.createElement("div");meta.className="jobmeta";meta.textContent=(job.srt?"MP3 + SRT matched":"Missing matching SRT")+" · "+(job.processed?job.count+" clips · "+job.verified+" verified":"Not processed");info.append(name,meta);const buttons=document.createElement("div");buttons.className="jobbuttons";const process=document.createElement("button");process.className="process";process.textContent=job.processed?"Process again":"Create WAV clips";process.disabled=!job.ready;process.addEventListener("click",()=>processJob(job.stem,process));const review=document.createElement("button");review.textContent="Review clips";review.disabled=!job.processed;review.addEventListener("click",()=>loadClips(job.stem));buttons.append(process,review);el.append(info,buttons);root.append(el)}}
async function processJob(stem,button){button.disabled=true;button.textContent="Processing…";try{const r=await api("/api/process/"+encodeURIComponent(stem),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({})});toast("Created "+r.created+" WAV · reused "+r.reused);await refresh();await loadClips(stem)}catch(e){toast(e.message)}finally{button.disabled=false;button.textContent="Process again"}}
async function loadClips(stem){try{const data=await api("/api/clips/"+encodeURIComponent(stem));activeStem=stem;$("clipsPanel").hidden=false;$("clipTitle").textContent="Review · "+stem;renderClips(data);$("clipsPanel").scrollIntoView({behavior:"smooth",block:"start"})}catch(e){toast(e.message)}}
function renderClips(data){const root=$("clips");root.innerHTML="";const segments=data.segments||[];const verified=segments.filter(s=>s.state==="verified").length;$("clipStats").textContent=verified+" / "+segments.length+" verified";for(const s of segments){const card=document.createElement("div");card.className="clip";const top=document.createElement("div");top.className="cliptop";const id=document.createElement("span");id.textContent="#"+s.id;const time=document.createElement("span");time.textContent=s.start.toFixed(2)+"s → "+s.end.toFixed(2)+"s";top.append(id,time);const text=document.createElement("div");text.className="cliptext";text.textContent=s.text;const audio=document.createElement("audio");audio.controls=true;audio.preload="none";audio.src="/api/wav/"+encodeURIComponent(activeStem)+"/"+encodeURIComponent(s.wav);const verify=document.createElement("button");verify.className="verify"+(s.state==="verified"?" done":"");verify.textContent=s.state==="verified"?"✓ Verified · undo":"Mark as verified";verify.addEventListener("click",async()=>{verify.disabled=true;try{const next=s.state==="verified"?"pending":"verified";await api("/api/clips/"+encodeURIComponent(activeStem)+"/"+s.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({state:next})});s.state=next;renderClips(data)}catch(e){toast(e.message)}finally{verify.disabled=false}});card.append(top,text,audio,verify);root.append(card)}}
refresh();refreshHuggingFace();
