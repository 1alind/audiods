const $=id=>document.getElementById(id);
let activeStem=null,pollTimer=null,autoRunning=false,reviewCursor="",currentReview=null,reviewSeen=0,reviewInitialTotal=0,reviewSkipped=0,yamnetSession=null,yamnetLabels=null,sileroVad=null,autoChecking=false;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),2800)}
async function api(url,options={}){const response=await fetch(url,options);const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Request failed");return data}
$("dashboardRefresh").addEventListener("click",refreshDashboard);
$("validateDataset").addEventListener("click",validateDataset);
$("hfDownloadBtn").addEventListener("click",downloadHuggingFace);
$("uploadVerifiedBtn").addEventListener("click",uploadVerified);
$("startReview").addEventListener("click",()=>startReview());
$("autoCheckBtn").addEventListener("click",autoCheckAll);
$("reviewSave").addEventListener("click",saveCurrentReview);
$("reviewPreview").addEventListener("click",previewCurrentReview);
$("reviewDelete").addEventListener("click",deleteCurrentReview);
$("reviewSkip").addEventListener("click",skipCurrentReview);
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
async function refreshDashboard(){try{const d=await api("/api/dashboard");$("statVerified").textContent=d.verified;$("statHours").textContent=d.verified_hours+"h";$("statPending").textContent=d.pending;$("statSpeakers").textContent=d.speakers;$("pendingCount").textContent=d.pending+" clips waiting";$("startReview").disabled=!d.pending}catch(e){console.warn(e)}}
async function saveSpeaker(){if(!activeStem)return;const button=$("saveSpeaker");button.disabled=true;try{const r=await api("/api/recordings/"+encodeURIComponent(activeStem)+"/speaker",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({speaker_id:$("speakerId").value,language:$("languageCode").value})});$("speakerId").value=r.speaker_id;$("languageCode").value=r.language;toast("Speaker and language metadata saved.");refreshDashboard()}catch(e){toast(e.message)}finally{button.disabled=false}}
async function validateDataset(){const button=$("validateDataset"),status=$("validationStatus");button.disabled=true;button.textContent="Validating…";status.textContent="Checking verified WAV files and metadata";try{const r=await api("/api/validate");status.textContent=r.checked+"/"+r.verified+" checked · "+r.errors+" errors · "+r.warnings+" warnings";status.className="muted "+(r.errors?"validation-error":r.warnings?"validation-warning":"validation-good");if(r.issues.length){const details=r.issues.slice(0,8).map(x=>x.stem+" #"+x.id+": "+x.message).join(" | ");toast(details)}else toast("Dataset validation passed.")}catch(e){status.textContent=e.message;toast(e.message)}finally{button.disabled=false;button.textContent="Validate verified dataset"}}
function renderJobs(jobs){
  const pending=jobs.reduce((n,job)=>n+(job.pending||0),0);
  $("pendingCount").textContent=pending+" clips waiting";
  $("startReview").disabled=!pending;
}
function reviewBusy(busy){
  ["reviewSave","reviewDelete","reviewSkip","reviewPreview"].forEach(id=>$(id).disabled=busy);
}
async function startReview(){
  reviewCursor="";reviewSeen=0;reviewSkipped=0;reviewInitialTotal=0;
  $("clipsPanel").hidden=false;
  $("clipsPanel").scrollIntoView({behavior:"smooth",block:"start"});
  await loadNextReview();
}
async function loadNextReview(){
  try{
    const url="/api/review/next"+(reviewCursor?"?after="+encodeURIComponent(reviewCursor):"");
    const result=await api(url);
    if(!reviewInitialTotal)reviewInitialTotal=result.total;
    currentReview=result.clip;
    if(!currentReview){
      $("reviewPosition").textContent=reviewSeen+" reviewed this session";
      $("reviewRemaining").textContent=result.total+" still pending";
      $("reviewProgressFill").style.width=(reviewInitialTotal?Math.min(100,reviewSeen/reviewInitialTotal*100):100)+"%";
      $("reviewSource").textContent=result.total?"Reached the end. Skipped clips are still waiting. Restart to review them.":"All clips reviewed. Your queue is clear.";
      $("reviewAudio").hidden=true;$("reviewText").hidden=true;
      document.querySelector(".review-transcript").hidden=true;
      document.querySelector(".review-edit").hidden=true;
      $("reviewSave").hidden=true;$("reviewDelete").hidden=true;$("reviewSkip").textContent="Start again";
      $("reviewSkip").disabled=false;$("reviewHint").textContent="No more clips after this point.";
      refresh();refreshDashboard();return;
    }
    $("reviewAudio").hidden=false;$("reviewText").hidden=false;
    document.querySelector(".review-transcript").hidden=false;
    document.querySelector(".review-edit").hidden=false;
    $("reviewSave").hidden=false;$("reviewDelete").hidden=false;$("reviewSkip").textContent="Skip →";
    $("reviewSource").textContent=currentReview.stem+" · Clip #"+currentReview.id;
    renderAutoCheck(currentReview.autoCheck);
    $("reviewAudio").src="/api/wav/"+encodeURIComponent(currentReview.stem)+"/"+encodeURIComponent(currentReview.segment.wav)+"?v="+encodeURIComponent(currentReview.updated||"");
    $("reviewAudio").load();
    $("reviewText").value=currentReview.segment.text||"";
    $("reviewStart").value=Number(currentReview.segment.start).toFixed(2);
    $("reviewEnd").value=Number(currentReview.segment.end).toFixed(2);
    $("reviewPosition").textContent="Clip "+(reviewSeen+1);
    $("reviewRemaining").textContent=result.total+" pending";
    $("reviewProgressFill").style.width=(reviewInitialTotal?Math.min(100,reviewSeen/reviewInitialTotal*100):0)+"%";
    $("reviewHint").textContent="Save ✓ to keep it · Delete to remove it · Skip to leave it for later";
    reviewBusy(false);
    $("reviewAudio").play().catch(()=>{});
  }catch(e){toast(e.message);reviewBusy(false)}
}
async function advanceReview(action){
  if(!currentReview)return;
  const clip=currentReview;
  reviewCursor=clip.stem+"/"+clip.id;
  reviewSeen++;
  if(action==="skip")reviewSkipped++;
  currentReview=null;
  await loadNextReview();
  refresh();refreshDashboard();refreshHfUploadStatus();
}
const YAMNET_MODEL_URL="https://huggingface.co/mydubber-org/yamnet-onnx/resolve/main/yamnet.onnx?download=true";
const YAMNET_LABELS_URL="https://huggingface.co/mydubber-org/yamnet-onnx/resolve/main/yamnet_class_map.csv";
function parseCsvLine(line){
  const out=[];let value="",quoted=false;
  for(let i=0;i<line.length;i++){const ch=line[i];if(ch==='"'){if(quoted&&line[i+1]==='"'){value+='"';i++}else quoted=!quoted}else if(ch===","&&!quoted){out.push(value);value=""}else value+=ch}
  out.push(value);return out;
}
async function loadYamnet(){
  if(yamnetSession&&yamnetLabels)return;
  if(!window.ort)throw new Error("ONNX Runtime could not load. Check your internet connection and reload.");
  $("autoCheckStage").textContent="Downloading audio model…";
  window.ort.env.wasm.wasmPaths="https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
  window.ort.env.wasm.numThreads=1;
  const [session,labelsResponse]=await Promise.all([
    window.ort.InferenceSession.create(YAMNET_MODEL_URL,{executionProviders:["wasm"],graphOptimizationLevel:"all"}),
    fetch(YAMNET_LABELS_URL)
  ]);
  if(!labelsResponse.ok)throw new Error("Could not download YAMNet class labels.");
  const lines=(await labelsResponse.text()).trim().split(/\r?\n/);
  yamnetLabels=lines.slice(1).map(line=>{const cols=parseCsvLine(line);return {index:Number(cols[0]),name:cols[2]||cols[1]||("Class "+cols[0])}}).sort((a,b)=>a.index-b.index);
  if(yamnetLabels.length<500)throw new Error("YAMNet labels file is incomplete.");
  yamnetSession=session;
  if(window.vad?.NonRealTimeVAD){
    try{sileroVad=await window.vad.NonRealTimeVAD.new({model:"v5",baseAssetPath:"https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/",onnxWASMBasePath:"https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/"})}
    catch(error){console.warn("Silero VAD unavailable; continuing with YAMNet:",error)}
  }
}
function resampleMono(audioBuffer,targetRate=16000){
  const channels=Array.from({length:audioBuffer.numberOfChannels},(_,i)=>audioBuffer.getChannelData(i));
  const sourceRate=audioBuffer.sampleRate,sourceLength=audioBuffer.length;
  const mono=new Float32Array(sourceLength);
  for(let c=0;c<channels.length;c++)for(let i=0;i<sourceLength;i++)mono[i]+=channels[c][i]/channels.length;
  if(sourceRate===targetRate)return mono;
  const length=Math.max(1,Math.floor(sourceLength*targetRate/sourceRate)),out=new Float32Array(length),ratio=sourceRate/targetRate;
  for(let i=0;i<length;i++){const pos=i*ratio,left=Math.floor(pos),right=Math.min(left+1,sourceLength-1),mix=pos-left;out[i]=mono[left]*(1-mix)+mono[right]*mix}
  return out;
}
function measureSilence(samples,rate=16000){
  const frame=Math.max(1,Math.floor(rate*.02));let silent=0,total=0;
  for(let i=0;i<samples.length;i+=frame){const end=Math.min(samples.length,i+frame);let sum=0;for(let j=i;j<end;j++)sum+=samples[j]*samples[j];const rms=Math.sqrt(sum/Math.max(1,end-i));if(rms<.006)silent++;total++}
  return total?Math.round(silent/total*100):0;
}
async function classifyClip(clip){
  const url="/api/wav/"+encodeURIComponent(clip.stem)+"/"+encodeURIComponent(clip.segment.wav)+"?auto="+Date.now();
  const response=await fetch(url);if(!response.ok)throw new Error("Could not load clip audio.");
  const bytes=await response.arrayBuffer();
  const AudioCtx=window.AudioContext||window.webkitAudioContext;
  if(!AudioCtx)throw new Error("This browser does not support audio decoding.");
  const context=new AudioCtx();
  let decoded;
  try{decoded=await context.decodeAudioData(bytes)}finally{await context.close().catch(()=>{})}
  const samples=resampleMono(decoded,16000),silencePercent=measureSilence(samples);
  let speechCoverage=null;
  if(sileroVad){try{let speechMs=0;for await(const part of sileroVad.run(samples,16000))speechMs+=Math.max(0,Number(part.end)-Number(part.start));speechCoverage=Math.min(100,Math.round(speechMs/Math.max(1,samples.length/16)*100))}catch(error){console.warn("Silero VAD failed for this clip; using YAMNet only:",error)}}
  const inputName=yamnetSession.inputNames[0],outputName=yamnetSession.outputNames[0];
  const tensor=new window.ort.Tensor("float32",samples,[samples.length]);
  const result=await yamnetSession.run({[inputName]:tensor});
  const output=result[outputName]||result[yamnetSession.outputNames[0]],data=output.data,dims=output.dims;
  const classes=Number(dims[dims.length-1])||521,frames=Math.max(1,Math.floor(data.length/classes)),means=new Float64Array(classes);
  for(let frame=0;frame<frames;frame++)for(let c=0;c<classes;c++)means[c]+=data[frame*classes+c]/frames;
  const ranked=Array.from(means,(score,index)=>({name:yamnetLabels[index]?.name||("Class "+index),score,index})).sort((a,b)=>b.score-a.score);
  const speech=Number(means[0]||0);
  const important=ranked.filter(item=>/^(Music|Singing|Musical instrument|Laughter|Applause|Explosion|Gunshot, gunfire|Sound effect|Siren|Alarm)$/i.test(item.name)&&item.score>=.12);
  const loudEvent=important.some(item=>item.score>=.2);
  const lowSpeech=speech<.06&&(speechCoverage===null||speechCoverage<20);
  const tooSilent=silencePercent>=65;
  const status=(loudEvent||lowSpeech||tooSilent)?"suspicious":speech>=.12?"clean":"review";
  const flags=[];
  if(loudEvent)flags.push("Possible background sound: "+important.filter(x=>x.score>=.2).map(x=>x.name).join(", "));
  if(lowSpeech)flags.push("Speech confidence is low.");
  if(tooSilent)flags.push("Large silent portion: "+silencePercent+"%.");
  if(!flags.length&&important.length)flags.push("Possible secondary sounds: "+important.map(x=>x.name).join(", "));
  return {status,speech:Number(speech.toFixed(4)),speechCoverage,silencePercent,top:ranked.slice(0,5).map(x=>({name:x.name,score:Number(x.score.toFixed(4))})),flags};
}
function renderAutoCheck(check){
  const el=$("reviewAiReport");
  if(!check){el.hidden=true;el.textContent="";return}
  el.hidden=false;el.className="ai-report "+(check.status==="clean"?"good":check.status==="suspicious"?"danger":"warning");
  const top=(check.top||[]).slice(0,4).map(x=>x.name+" "+Math.round(Number(x.score)*100)+"%").join(" · ");
  const flags=(check.flags||[]).join(" ");
  el.replaceChildren();
  const heading=document.createElement("strong");
  heading.textContent=check.status==="clean"?"Automatic check: likely clean":check.status==="suspicious"?"Automatic check: suspicious audio":check.status==="error"?"Automatic check failed":"Automatic check: listen carefully";
  el.appendChild(heading);
  const line=value=>{const div=document.createElement("div");div.className="ai-detail";div.textContent=value;el.appendChild(div)};
  line("YAMNet speech score: "+Math.round(Number(check.speech)*100)+"% · Silero speech coverage: "+(check.speechCoverage==null?"unavailable":Number(check.speechCoverage)+"%")+" · Silent: "+Number(check.silencePercent||0)+"%");
  line(flags||"No strong sound issue detected.");line("Top sounds: "+top);line("AI screening is not a final judge. Listen before accepting.");
}
function setAutoCheckProgress(done,total,message){
  const percent=total?Math.round(done/total*100):0;
  $("autoCheckProgress").hidden=false;$("autoCheckFill").style.width=percent+"%";
  $("autoCheckPercent").textContent=percent+"%";$("autoCheckStage").textContent="Checking clips · "+done+"/"+total;
  $("autoCheckStatus").textContent=message;
}
async function autoCheckAll(){
  if(autoChecking)return;
  autoChecking=true;const button=$("autoCheckBtn");button.disabled=true;button.textContent="Checking…";
  let done=0,clean=0,suspicious=0,review=0,failed=0,cursor="";
  $("autoCheckProgress").hidden=false;
  try{
    await loadYamnet();
    const first=await api("/api/review/next");
    const total=first.total;
    if(!total){setAutoCheckProgress(0,0,"No pending clips to check.");toast("No pending clips.");return}
    setAutoCheckProgress(0,total,"Model ready. Analyzing locally on this device…");
    while(true){
      const url="/api/review/next"+(cursor?"?after="+encodeURIComponent(cursor):"");
      const data=cursor?await api(url):first,clip=data.clip;
      if(!clip)break;
      cursor=clip.stem+"/"+clip.id;
      try{
        const result=await classifyClip(clip);
        await api("/api/auto-check",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({stem:clip.stem,id:clip.id,start:clip.segment.start,end:clip.segment.end,result})});
        if(result.status==="clean")clean++;else if(result.status==="suspicious")suspicious++;else review++;
      }catch(error){
        failed++;
        await api("/api/auto-check",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({stem:clip.stem,id:clip.id,start:clip.segment.start,end:clip.segment.end,result:{status:"error",flags:[error.message]}})}).catch(()=>{});
      }
      done++;setAutoCheckProgress(done,total,"Clean "+clean+" · Suspicious "+suspicious+" · Listen "+review+" · Failed "+failed+" · "+clip.stem+" #"+clip.id);
    }
    $("autoCheckStage").textContent="Automatic check complete";
    $("autoCheckStatus").textContent=clean+" likely clean · "+suspicious+" suspicious · "+review+" need listening · "+failed+" failed. Nothing was deleted or verified.";
    toast("Automatic audio check completed.");
    if(currentReview){const saved=await api("/api/auto-check/"+encodeURIComponent(currentReview.stem)+"/"+encodeURIComponent(currentReview.id));currentReview.autoCheck=saved.check;renderAutoCheck(saved.check)}
    refreshDashboard();
  }catch(error){$("autoCheckStatus").textContent=error.message;toast(error.message)}
  finally{autoChecking=false;button.disabled=false;button.textContent="Auto-check pending clips"}
}
async function previewCurrentReview(){
  if(!currentReview)return;
  const button=$("reviewPreview");
  reviewBusy(true);button.textContent="Regenerating…";
  try{
    const clip=currentReview,seg=clip.segment;
    const start=Number($("reviewStart").value),end=Number($("reviewEnd").value),text=$("reviewText").value.trim();
    if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start)throw new Error("Enter valid start and end times.");
    if(!text)throw new Error("Transcript cannot be empty.");
    if(start!==Number(seg.start)||end!==Number(seg.end)||text!==seg.text){
      const result=await api("/api/clips/"+encodeURIComponent(clip.stem)+"/"+clip.id+"/edit",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({start,end,text})});
      currentReview.segment=result.segment;
      currentReview.updated=result.updated||String(Date.now());
      $("reviewAudio").src="/api/wav/"+encodeURIComponent(clip.stem)+"/"+encodeURIComponent(result.segment.wav)+"?v="+Date.now();
      $("reviewAudio").load();
      toast("New WAV generated. Listen and save when ready.");
    }else{
      $("reviewAudio").currentTime=0;
      toast("No timing or text changes to regenerate.");
    }
    await $("reviewAudio").play().catch(()=>{});
  }catch(e){toast(e.message)}
  finally{reviewBusy(false);button.textContent="Regenerate & preview"}
}
async function saveCurrentReview(){
  if(!currentReview)return;
  reviewBusy(true);$("reviewSave").textContent="Saving…";
  try{
    const clip=currentReview,seg=clip.segment;
    const start=Number($("reviewStart").value),end=Number($("reviewEnd").value),text=$("reviewText").value.trim();
    if(start!==Number(seg.start)||end!==Number(seg.end)||text!==seg.text){
      await api("/api/clips/"+encodeURIComponent(clip.stem)+"/"+clip.id+"/edit",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({start,end,text})});
    }
    await api("/api/clips/"+encodeURIComponent(clip.stem)+"/"+clip.id,{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({state:"verified"})});
    toast("Saved to verified archive.");
    await advanceReview("save");
  }catch(e){toast(e.message);reviewBusy(false)}
  finally{$("reviewSave").textContent="Save ✓"}
}
async function deleteCurrentReview(){
  if(!currentReview)return;
  reviewBusy(true);$("reviewDelete").textContent="Deleting…";
  try{
    const clip=currentReview;
    await api("/api/clips/"+encodeURIComponent(clip.stem)+"/"+clip.id,{method:"DELETE"});
    toast("Clip deleted.");
    await advanceReview("delete");
  }catch(e){toast(e.message);reviewBusy(false)}
  finally{$("reviewDelete").textContent="Delete"}
}
async function skipCurrentReview(){
  if(!currentReview){await startReview();return}
  reviewBusy(true);
  await advanceReview("skip");
}

refresh();refreshDashboard();refreshHuggingFace();refreshAutoStatus();refreshHfUploadStatus();
