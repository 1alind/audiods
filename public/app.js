const $=id=>document.getElementById(id);
let activeStem=null,pollTimer=null,autoRunning=false,reviewCursor="",currentReview=null,reviewSeen=0,reviewInitialTotal=0,reviewSkipped=0,autoChecking=false;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toast.timer);toast.timer=setTimeout(()=>el.classList.remove("show"),2800)}
async function api(url,options={}){const response=await fetch(url,options);const data=await response.json().catch(()=>({}));if(!response.ok)throw new Error(data.error||"Request failed");return data}
$("dashboardRefresh").addEventListener("click",refreshDashboard);
$("validateDataset").addEventListener("click",validateDataset);
$("hfDownloadBtn").addEventListener("click",downloadHuggingFace);
$("uploadVerifiedBtn").addEventListener("click",uploadVerified);
$("startReview").addEventListener("click",()=>startReview());
$("autoCheckBtn").addEventListener("click",autoCheckAll);
$("youtubeSubtitleBtn").addEventListener("click",downloadYoutubeSubtitles);
$("youtubeMatchBtn").addEventListener("click",matchYoutubeSubtitles);
$("reviewSave").addEventListener("click",saveCurrentReview);
$("reviewPreview").addEventListener("click",previewCurrentReview);
$("reviewDelete").addEventListener("click",deleteCurrentReview);
$("reviewSkip").addEventListener("click",skipCurrentReview);
function renderYoutubeSubtitleTask(task){
  const wrap=$("youtubeSubtitleProgress"),percent=Math.max(0,Math.min(100,Number(task.percent)||0));
  wrap.hidden=task.phase==="idle";
  $("youtubeSubtitleFill").style.width=percent+"%";
  $("youtubeSubtitlePercent").textContent=percent+"%";
  $("youtubeSubtitleStage").textContent=task.phase==="listing"?"Listing channel videos":task.phase==="checking"?"Checking tracks":task.phase==="downloading"?"Downloading subtitles":task.phase==="complete"?"Completed":task.phase==="error"?"Stopped":"Preparing";
  $("youtubeSubtitleMessage").textContent=(task.message||"")+(task.current?" · "+task.current:"");
  if(task.results?.length){
    const box=$("youtubeSubtitleResults");box.hidden=false;box.replaceChildren();
    for(const item of task.results){
      const card=document.createElement("div");card.className="youtube-result";
      const title=document.createElement("strong");title.textContent=item.title||item.url||"Video";card.append(title);
      const detail=document.createElement("p");detail.className="muted";
      const duration=item.duration==null?"Duration unavailable":Math.floor(item.duration/60)+"m "+String(Math.floor(item.duration%60)).padStart(2,"0")+"s";
      detail.textContent=item.error||item.skipReason?((item.error||"Skipped: "+item.skipReason)+" · "+duration):("Manual: "+(item.manual?.length||0)+" language(s) · Automatic: "+(item.automatic?.length||0)+" language(s) · "+duration);
      card.append(detail);
      if(item.id){const id=document.createElement("small");id.textContent="Video ID: "+item.id;card.append(id)}
      box.append(card);
    }
  }
  if(!task.running&&task.phase==="complete"){
    const ok=(task.results||[]).filter(x=>!x.error).length;
    $("youtubeSubtitleStatus").textContent=ok+" / "+(task.total||task.results?.length||0)+" video(s) processed. Subtitle files saved locally.";
  }else if(task.phase==="error")$("youtubeSubtitleStatus").textContent=task.error||task.message;
}
async function downloadYoutubeSubtitles(){
  const button=$("youtubeSubtitleBtn"),urls=$("youtubeUrls").value.trim()||"https://www.youtube.com/@haithamtalaatenglish9895/videos";
  button.disabled=true;button.textContent="Starting…";
  try{
    await api("/api/youtube-subtitles/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({urls})});
    let task;
    do{
      await new Promise(resolve=>setTimeout(resolve,900));
      task=await api("/api/youtube-subtitles/status");
      renderYoutubeSubtitleTask(task);
    }while(task.running);
    if(task.phase==="error")throw new Error(task.error||task.message);
    const failed=(task.results||[]).filter(x=>x.error).length;
    toast("Subtitle download finished"+(failed?" · "+failed+" video(s) need attention":""));
  }catch(error){$("youtubeSubtitleStatus").textContent=error.message;toast(error.message)}
  finally{button.disabled=false;button.textContent="Download subtitles"}
}


async function matchYoutubeSubtitles(){
  const button=$("youtubeMatchBtn"),box=$("youtubeMatchResults");
  button.disabled=true;button.textContent="Comparing…";box.hidden=false;box.replaceChildren();
  try{
    const result=await api("/api/youtube-subtitles/match");
    const summary=document.createElement("p");summary.className="muted";
    summary.textContent="Compared "+result.recordings+" recordings against "+result.tracks+" downloaded subtitle tracks. Matches are ranked by transcript word overlap.";
    box.append(summary);
    for(const item of result.matches){
      const card=document.createElement("div");card.className="youtube-result";
      const title=document.createElement("strong");title.textContent=item.recording;card.append(title);
      const best=item.best;
      const detail=document.createElement("p");detail.className="muted";
      detail.textContent=best.title+" · "+best.language+" · "+best.kind+" · Similarity "+Math.round(best.score*100)+"% · "+best.matchedWords+"/"+best.sourceWords+" source words";
      card.append(detail);
      const link=document.createElement("a");link.href=best.url;link.target="_blank";link.rel="noopener";link.textContent="Open matched YouTube video";card.append(link);
      if(best.score<0.12){const warn=document.createElement("small");warn.textContent="Weak match. Check manually before using it.";card.append(warn)}
      const diff=item.difference;
      if(diff&&diff.available){
        const stats=document.createElement("p");stats.className="diff-stats";
        stats.textContent="Same: "+diff.matched+" · Only in SRT: "+diff.removed+" · Only in YouTube: "+diff.added;
        card.append(stats);
        if(diff.timing){const timing=document.createElement("small");const offset=diff.timing.medianOffset;timing.className="diff-timing";timing.textContent="Median subtitle timing offset: "+(offset>0?"+":"")+offset.toFixed(2)+"s (YouTube vs SRT, "+diff.timing.samples+" matched words)";card.append(timing)}
        const legend=document.createElement("div");legend.className="diff-legend";legend.textContent="Red = only in SRT · Green = only in YouTube";card.append(legend);
        const comparison=document.createElement("div");comparison.className="diff-comparison";
        for(const side of ["srt","youtube"]){
          const section=document.createElement("section");section.className="diff-side";
          const heading=document.createElement("strong");heading.textContent=side==="srt"?"Original SRT":"YouTube VTT";section.append(heading);
          const text=document.createElement("div");text.className="diff-text";
          for(const run of diff.runs){
            if(side==="srt"&&run.type==="added")continue;
            if(side==="youtube"&&run.type==="removed")continue;
            const span=document.createElement("span");span.className=run.type==="same"?"diff-word":run.type==="removed"?"diff-word removed":"diff-word added";
            span.textContent=run.words.join(" ")+" ";text.append(span);
          }
          section.append(text);comparison.append(section);
        }
        card.append(comparison);
      }else if(diff){const note=document.createElement("small");note.textContent=diff.reason||"Text diff unavailable.";card.append(note)}
      box.append(card);
    }
  }catch(error){const p=document.createElement("p");p.className="muted";p.textContent=error.message;box.append(p)}
  finally{button.disabled=false;button.textContent="Match subtitles to recordings"}
}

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
    refreshDashboard();toast("Termux audio checks complete.");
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

refresh();refreshDashboard();refreshHuggingFace();refreshAutoStatus();refreshHfUploadStatus();
