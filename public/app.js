const $=id=>document.getElementById(id);
let activeStem=null,pollTimer=null,autoRunning=false,reviewCursor="",currentReview=null,reviewSeen=0,reviewInitialTotal=0,reviewSkipped=0,autoChecking=false,lastAutoCheckRunning=false;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),2800)}
async function api(url,options={}){const response=await fetch(url,options);const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Request failed");return data}
let updateReloadTimer=null;
async function refreshUpdateStatus(){
  try{
    const u=await api("/api/update/status"),el=$("updateStatus");
    if(!el)return;
    el.textContent=u.state==="checking"?"CHECKING…":u.state==="pending"?"UPDATE WAITING":u.state==="installing"?"INSTALLING…":u.state==="restarting"?"RESTARTING…":u.state==="error"?"UPDATE PAUSED":u.state==="current"?"UP TO DATE":"AUTO-UPDATE ON";
    el.title=u.error||u.message||"AudioDS checks GitHub every 10 minutes.";
    el.className="update-status"+(u.state==="error"?" update-error":u.state==="restarting"?" update-working":"");
    if(u.state==="restarting"&&!updateReloadTimer)updateReloadTimer=setTimeout(()=>location.reload(),6500);
  }catch(e){}
}
refreshUpdateStatus();
setInterval(refreshUpdateStatus,30000);
$("dashboardRefresh").addEventListener("click",refreshDashboard);
$("validateDataset").addEventListener("click",validateDataset);
$("hfDownloadBtn").addEventListener("click",downloadHuggingFace);
$("uploadVerifiedBtn").addEventListener("click",uploadVerified);
$("hfTokenSave").addEventListener("click",saveHfToken);
$("hfTokenRemove").addEventListener("click",removeHfToken);
$("hfTokenToggle").addEventListener("click",()=>{const input=$("hfTokenInput"),show=input.type==="password";input.type=show?"text":"password";$("hfTokenToggle").textContent=show?"Hide":"Show"});
$("startReview").addEventListener("click",()=>startReview());
$("autoCheckBtn").addEventListener("click",autoCheckAll);
$("reviewSave").addEventListener("click",saveCurrentReview);
$("reviewPreview").addEventListener("click",previewCurrentReview);
$("reviewDelete").addEventListener("click",deleteCurrentReview);
$("reviewSkip").addEventListener("click",skipCurrentReview);
async function refreshHfUploadStatus(){
  try{const s=await api("/api/hf/status");
    $("hfUploadStatus").textContent=s.configured?s.verified+" verified clips ready · destination "+s.repo+"/verified_clips":s.verified+" verified clips · save a Hugging Face token to enable uploads";
    $("uploadVerifiedBtn").disabled=!s.configured||!s.verified;
    $("uploadVerifiedBtn").textContent="Upload verified clips ("+s.verified+")";
    $("hfTokenState").textContent=s.configured?"Token saved on this device ✓":"No token saved";
    $("hfTokenRemove").hidden=!s.configured;
  }catch(e){$("hfUploadStatus").textContent=e.message;$("hfTokenState").textContent=e.message}
}
async function saveHfToken(){
  const input=$("hfTokenInput"),button=$("hfTokenSave"),token=input.value.trim();
  if(!token){toast("Paste your Hugging Face token first.");input.focus();return}
  button.disabled=true;button.textContent="Saving…";
  try{await api("/api/hf/token",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({token})});input.value="";input.type="password";$("hfTokenToggle").textContent="Show";toast("Hugging Face token saved on this device.");await refreshHfUploadStatus()}
  catch(e){toast(e.message);$("hfTokenState").textContent=e.message}
  finally{button.disabled=false;button.textContent="Save token"}
}
async function removeHfToken(){
  const button=$("hfTokenRemove");
  if(!confirm("Remove the saved Hugging Face token from this device?"))return;
  button.disabled=true;
  try{await api("/api/hf/token",{method:"DELETE"});toast("Saved token removed.");await refreshHfUploadStatus()}
  catch(e){toast(e.message)}
  finally{button.disabled=false}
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
  line("YAMNet speech score: "+Math.round(Number(check.speech)*100)+"% · Silent: "+Number(check.silencePercent||0)+"%");
  if(check.metrics){const m=check.metrics;line("Duration: "+Number(m.duration||0).toFixed(2)+"s · RMS: "+Number(m.rms||0).toFixed(3)+" · Peak: "+Number(m.peak||0).toFixed(3));line("Clipping: "+Number(m.clippingPercent||0)+"% · Longest silence: "+Number(m.longestSilence||0).toFixed(2)+"s · Edge silence: "+Number(m.leadingSilence||0).toFixed(2)+"s / "+Number(m.trailingSilence||0).toFixed(2)+"s");}
  if(check.speechCoverage!=null)line("Speech frame coverage: "+Math.round(Number(check.speechCoverage)*100)+"% · Peak speech score: "+Math.round(Number(check.speechPeak||0)*100)+"%");
  if(check.transcript)line("Transcript: "+check.transcript.words+" words · "+check.transcript.characters+" letters/numbers · "+check.transcript.charactersPerSecond+" chars/sec");
  line(flags||"No strong sound issue detected.");line("Top sounds: "+top);
  if(check.soundEvents?.length)line("Detected sound events: "+check.soundEvents.slice(0,6).map(x=>x.name+" "+Math.round(Number(x.score||0)*100)+"%").join(" · "));
  line("AI screening is not a final judge. Listen before accepting.");
}
let reportFilter="review",latestAutoCheckReport=null;
function renderAutoCheckFilters(){
  const wrap=$("reportFilters"),report=latestAutoCheckReport;
  if(!wrap||!report)return;
  const filters=[["all","All",report.total],["review","Needs review",report.counts.review],["suspicious","Suspicious",report.counts.suspicious],["clean","Clean",report.counts.clean],["error","Failed",report.counts.error]];
  wrap.replaceChildren();
  filters.forEach(([key,label,count])=>{
    const button=document.createElement("button");button.type="button";button.className="report-filter"+(reportFilter===key?" active":"");
    button.textContent=label+" ("+count+")";button.setAttribute("aria-pressed",String(reportFilter===key));
    button.addEventListener("click",()=>{reportFilter=key;renderAutoCheckFilters();renderAutoCheckReportRows()});
    wrap.appendChild(button);
  });
}
function renderAutoCheckReportRows(){
  const rows=$("reportRows"),report=latestAutoCheckReport;
  if(!report)return;
  const shown=reportFilter==="all"?(report.results||[]):(report.results||[]).filter(item=>item.status===reportFilter);
  rows.replaceChildren();
  if(!shown.length){const empty=document.createElement("p");empty.className="muted";empty.textContent=reportFilter==="suspicious"?"No suspicious clips.":"No clips in this filter.";rows.appendChild(empty);return}
  shown.forEach(item=>{
    const article=document.createElement("article");article.className="report-row "+item.status;
    const head=document.createElement("div");head.className="report-row-head";
    const name=document.createElement("strong");name.textContent=item.key;
    const state=document.createElement("span");state.textContent=item.status==="clean"?"Likely clean":item.status==="suspicious"?"Suspicious":item.status==="error"?"Failed":"Review";
    head.append(name,state);article.appendChild(head);
    const detail=document.createElement("p");detail.textContent="Speech "+Math.round(Number(item.speech||0)*100)+"% · Silence "+Number(item.silencePercent||0)+"%";article.appendChild(detail);
    if(item.metrics){const m=item.metrics;const quality=document.createElement("p");quality.textContent="Duration "+Number(m.duration||0).toFixed(2)+"s · RMS "+Number(m.rms||0).toFixed(3)+" · Peak "+Number(m.peak||0).toFixed(3)+" · Clipping "+Number(m.clippingPercent||0)+"% · Longest silence "+Number(m.longestSilence||0).toFixed(2)+"s · Edge silence "+Number(m.leadingSilence||0).toFixed(2)+"s / "+Number(m.trailingSilence||0).toFixed(2)+"s";article.appendChild(quality)}
    if(item.speechCoverage!=null||item.transcript){const extra=document.createElement("p");extra.textContent="Speech coverage "+Math.round(Number(item.speechCoverage||0)*100)+"%"+(item.transcript?" · Transcript "+item.transcript.words+" words · "+item.transcript.charactersPerSecond+" chars/sec":"");article.appendChild(extra)}
    if(item.soundEvents?.length){const detected=document.createElement("p");detected.textContent="Detected sound events: "+item.soundEvents.slice(0,5).map(x=>x.name+" "+Math.round(Number(x.score||0)*100)+"%").join(" · ");article.appendChild(detected)}
    const flags=[...(item.flags||[])];if(flags.length){const note=document.createElement("p");note.textContent=flags.join(" ");article.appendChild(note)}
    const sounds=(item.top||[]).slice(0,3).map(x=>x.name+" "+Math.round(Number(x.score||0)*100)+"%").join(" · ");
    if(sounds){const top=document.createElement("p");top.textContent="Top sounds: "+sounds;article.appendChild(top)}
    {
      const parts=String(item.key||"").split("/"),clipId=parts.pop(),stem=parts.join("/");
      const audio=document.createElement("audio");audio.controls=true;audio.preload="none";audio.className="report-audio";
      audio.src="/api/wav/"+encodeURIComponent(stem)+"/"+encodeURIComponent(clipId+".wav");
      audio.setAttribute("aria-label","Listen to clip "+item.key);
      article.appendChild(audio);
      const actions=document.createElement("div");actions.className="report-actions";
      const edit=document.createElement("button");edit.type="button";edit.className="quiet";edit.textContent="View / edit clip";
      const clean=document.createElement("button");clean.type="button";clean.className="mark-clean";clean.textContent=item.manuallyMarkedClean?"Marked clean ✓":"Mark as clean";
      clean.disabled=!!item.manuallyMarkedClean;
      const remove=document.createElement("button");remove.type="button";remove.className="delete-clip";remove.textContent="Delete permanently";
      actions.append(edit,clean,remove);article.appendChild(actions);
      clean.addEventListener("click",async()=>{
        if(!confirm("Mark this clip as clean? It will be excluded from future automatic rechecks unless its timing changes."))return;
        clean.disabled=true;clean.textContent="Saving…";
        try{
          await api("/api/auto-check/"+encodeURIComponent(stem)+"/"+encodeURIComponent(clipId)+"/mark-clean",{method:"POST"});
          toast("Clip marked as clean.");await loadAutoCheckReport();
        }catch(error){toast(error.message);clean.disabled=false;clean.textContent="Mark as clean"}
      });
      edit.addEventListener("click",async()=>{
        if(article.querySelector(".report-editor"))return;
        edit.disabled=true;
        try{
          const detail=await api("/api/clips/"+encodeURIComponent(stem)+"/"+encodeURIComponent(clipId)+"/details");
          const segment=detail.segment,editor=document.createElement("div");editor.className="report-editor";
          const startLabel=document.createElement("label");startLabel.textContent="Start (seconds)";
          const startInput=document.createElement("input");startInput.type="number";startInput.min="0";startInput.step="0.01";startInput.value=Number(segment.start).toFixed(2);startLabel.appendChild(startInput);
          const endLabel=document.createElement("label");endLabel.textContent="End (seconds)";
          const endInput=document.createElement("input");endInput.type="number";endInput.min="0";endInput.step="0.01";endInput.value=Number(segment.end).toFixed(2);endLabel.appendChild(endInput);
          const textLabel=document.createElement("label");textLabel.className="report-text-label";textLabel.textContent="Transcript";
          const textInput=document.createElement("textarea");textInput.rows=3;textInput.maxLength=2000;textInput.value=segment.text||"";textLabel.appendChild(textInput);
          const preview=document.createElement("button");preview.type="button";preview.className="quiet";preview.textContent="Preview timing";
          const save=document.createElement("button");save.type="button";save.className="primary";save.textContent="Save changes";
          const cancel=document.createElement("button");cancel.type="button";cancel.className="quiet";cancel.textContent="Cancel";
          const previewAudio=document.createElement("audio");previewAudio.controls=true;previewAudio.preload="none";previewAudio.className="report-preview-audio";previewAudio.hidden=true;
          let previewUrl="";
          const editorActions=document.createElement("div");editorActions.className="report-actions";editorActions.append(preview,save,cancel);
          editor.append(startLabel,endLabel,textLabel,editorActions,previewAudio);article.appendChild(editor);
          const clearPreview=()=>{previewAudio.pause();if(previewUrl)URL.revokeObjectURL(previewUrl);previewUrl="";previewAudio.removeAttribute("src");previewAudio.load();previewAudio.hidden=true};
          cancel.addEventListener("click",()=>{clearPreview();editor.remove()});
          preview.addEventListener("click",async()=>{
            preview.disabled=true;preview.textContent="Generating preview…";
            try{
              const response=await fetch("/api/clips/"+encodeURIComponent(stem)+"/"+encodeURIComponent(clipId)+"/preview",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({start:Number(startInput.value),end:Number(endInput.value)})});
              if(!response.ok){const error=await response.json().catch(()=>({}));throw new Error(error.error||"Could not generate preview")}
              const blob=await response.blob();clearPreview();previewUrl=URL.createObjectURL(blob);previewAudio.src=previewUrl;previewAudio.hidden=false;await previewAudio.play().catch(()=>{});toast("Preview ready. Listen before saving.");
            }catch(error){toast(error.message)}
            finally{preview.disabled=false;preview.textContent="Preview timing"}
          });
          save.addEventListener("click",async()=>{
            save.disabled=true;save.textContent="Saving…";
            try{
              const result=await api("/api/clips/"+encodeURIComponent(stem)+"/"+encodeURIComponent(clipId)+"/edit",{method:"PATCH",headers:{"Content-Type":"application/json"},body:JSON.stringify({start:Number(startInput.value),end:Number(endInput.value),text:textInput.value})});
              clearPreview();audio.src="/api/wav/"+encodeURIComponent(stem)+"/"+encodeURIComponent(result.segment.wav)+"?v="+Date.now();audio.load();
              toast("Clip text and timing updated.");await loadAutoCheckReport();refreshDashboard();refreshHfUploadStatus();
            }catch(error){toast(error.message);save.disabled=false;save.textContent="Save changes"}
          });
        }catch(error){toast(error.message)}
        finally{edit.disabled=false}
      });
      remove.addEventListener("click",async()=>{
        if(!confirm("Permanently delete this clip, its WAV, transcript, and automatic-check record? This cannot be undone."))return;
        remove.disabled=true;remove.textContent="Deleting…";
        try{
          await api("/api/clips/"+encodeURIComponent(stem)+"/"+encodeURIComponent(clipId)+"/permanent",{method:"DELETE"});
          toast("Clip permanently deleted.");await loadAutoCheckReport();refreshDashboard();refreshHfUploadStatus();
        }catch(error){toast(error.message);remove.disabled=false;remove.textContent="Delete permanently"}
      });
    }
    rows.appendChild(article);
  });
}
async function monitorAutoCheckTask(){
  try{
    const task=await api("/api/auto-check/status");
    if(task.running){
      lastAutoCheckRunning=true;
      setAutoCheckProgress(task.done||0,task.total||0,task.message||"Running automatic clip checks…");
      if(task.current)$("autoCheckStatus").textContent=(task.message||"Checking")+" · "+task.current;
    }else if(lastAutoCheckRunning){
      lastAutoCheckRunning=false;
      $("autoCheckStage").textContent="Automatic checks complete";
      $("autoCheckStatus").textContent=task.message||"Automatic clip checks finished.";
      await loadAutoCheckReport();
    }
  }catch(error){console.warn("Auto-check status:",error.message)}
}
async function loadAutoCheckReport(){
  const panel=$("autoCheckReport"),summary=$("reportSummary"),rows=$("reportRows");
  try{
    const report=await api("/api/auto-check/report");
    latestAutoCheckReport=report;
    if(!report.total){panel.hidden=true;rows.replaceChildren();return}
    panel.hidden=false;
    $("reportChecked").textContent=report.total+" clips checked";
    summary.replaceChildren();
    [["Clean",report.counts.clean],["Suspicious",report.counts.suspicious],["Needs review",report.counts.review],["Failed",report.counts.error]].forEach(([label,count])=>{
      const card=document.createElement("div");card.className="report-stat "+label.toLowerCase().replace(/\s+/g,"-");
      const value=document.createElement("strong");value.textContent=count;
      const caption=document.createElement("span");caption.textContent=label;
      card.append(value,caption);summary.appendChild(card);
    });
    renderAutoCheckFilters();
    renderAutoCheckReportRows();
  }catch(error){panel.hidden=false;rows.textContent="Could not load report: "+error.message}
}
function setAutoCheckProgress(done,total,message){
  const percent=total?Math.round(done/total*100):0;
  $("autoCheckProgress").hidden=false;$("autoCheckFill").style.width=percent+"%";
  $("autoCheckPercent").textContent=percent+"%";$("autoCheckStage").textContent="Checking clips · "+done+"/"+total;
  $("autoCheckStatus").textContent=message;
}
async function autoCheckAll(){
  if(autoChecking)return;
  autoChecking=true;const button=$("autoCheckBtn");button.disabled=true;button.textContent="Checking on Termux…";
  $("autoCheckProgress").hidden=false;
  try{
    await api("/api/auto-check/run",{method:"POST"});
    let state;
    do{
      await new Promise(resolve=>setTimeout(resolve,900));
      state=await api("/api/auto-check/status");
      setAutoCheckProgress(state.done||0,state.total||0,state.message||"Running local model…");
      if(state.current)$("autoCheckStatus").textContent=(state.message||"Checking")+" · "+state.current;
    }while(state.running);
    if(state.phase==="error")throw new Error(state.error||state.message||"Local automatic check failed.");
    $("autoCheckStage").textContent="Automatic check complete";
    $("autoCheckStatus").textContent=state.message||"Checks complete. Nothing was deleted or verified.";
    if(currentReview){const saved=await api("/api/auto-check/"+encodeURIComponent(currentReview.stem)+"/"+encodeURIComponent(currentReview.id));currentReview.autoCheck=saved.check;renderAutoCheck(saved.check);}
    await loadAutoCheckReport();refreshDashboard();toast("Termux audio checks complete.");
  }catch(error){$("autoCheckStatus").textContent=error.message;toast(error.message);}
  finally{autoChecking=false;button.disabled=false;button.textContent="Auto-check all clips";}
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

refresh();refreshDashboard();refreshHuggingFace();refreshAutoStatus();refreshHfUploadStatus();loadAutoCheckReport();monitorAutoCheckTask();setInterval(monitorAutoCheckTask,3000);
