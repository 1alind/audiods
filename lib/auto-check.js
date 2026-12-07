"use strict";
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawn } = require("node:child_process");
const ort = require("onnxruntime-web/wasm");

const DIR = path.join(__dirname, "..", "data", "models");
const MODEL = path.join(DIR, "yamnet.onnx");
const LABELS = path.join(DIR, "yamnet_class_map.csv");
const MODEL_URL = "https://huggingface.co/mydubber-org/yamnet-onnx/resolve/main/yamnet.onnx?download=true";
const LABEL_URL = "https://huggingface.co/mydubber-org/yamnet-onnx/resolve/main/yamnet_class_map.csv";
let sessionPromise, labelsPromise;

async function download(url, file, min) {
  try { if ((await fs.stat(file)).size >= min) return; } catch {}
  await fs.mkdir(DIR, { recursive: true });
  const response = await fetch(url);
  if (!response.ok) throw new Error("Download failed: HTTP " + response.status);
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length < min) throw new Error("Downloaded file is incomplete.");
  const temp = file + ".tmp";
  await fs.writeFile(temp, data);
  await fs.rename(temp, file);
}
function csvLine(line) {
  const out=[]; let value="", quoted=false;
  for(let i=0;i<line.length;i++){const c=line[i];if(c==='"'){if(quoted&&line[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}else if(c===","&&!quoted){out.push(value);value="";}else value+=c;}
  out.push(value);return out;
}
async function getLabels() {
  if(!labelsPromise) labelsPromise=(async()=>{
    await download(LABEL_URL,LABELS,1000);
    const rows=(await fs.readFile(LABELS,"utf8")).trim().split(/\r?\n/).slice(1);
    const result=rows.map(line=>{const c=csvLine(line);return {index:Number(c[0]),name:c[2]||c[1]||("Class "+c[0])};}).sort((a,b)=>a.index-b.index);
    if(result.length<500)throw new Error("YAMNet labels are incomplete.");
    return result;
  })().catch(e=>{labelsPromise=null;throw e;});
  return labelsPromise;
}
async function getSession() {
  if(!sessionPromise)sessionPromise=(async()=>{
    await download(MODEL_URL,MODEL,1000000);
    ort.env.wasm.wasmPaths=path.dirname(require.resolve("onnxruntime-web/wasm"))+path.sep;
    ort.env.wasm.numThreads=1;
    const modelBytes=await fs.readFile(MODEL);
    return ort.InferenceSession.create(modelBytes,{executionProviders:["wasm"],graphOptimizationLevel:"all"});
  })().catch(e=>{sessionPromise=null;throw e;});
  return sessionPromise;
}
function decode(file) {
  return new Promise((resolve,reject)=>{
    const child=spawn("ffmpeg",["-hide_banner","-loglevel","error","-i",file,"-map","0:a:0","-ac","1","-ar","16000","-f","f32le","pipe:1"]);
    const chunks=[];let err="";
    child.stdout.on("data",c=>chunks.push(c));child.stderr.on("data",c=>err+=c.toString());
    child.on("error",reject);child.on("close",code=>{
      if(code!==0)return reject(new Error(err||"FFmpeg decode failed."));
      const b=Buffer.concat(chunks),n=Math.floor(b.length/4);if(!n)return reject(new Error("No audio samples."));
      const samples=new Float32Array(n);for(let i=0;i<n;i++)samples[i]=b.readFloatLE(i*4);resolve(samples);
    });
  });
}
function measure(samples) {
  const frame=320, threshold=.006;
  let silentFrames=0,longestSilent=0,currentSilent=0,peak=0,clipped=0,sum=0,dc=0;
  const frameRms=[];
  for(let i=0;i<samples.length;i+=frame){
    const end=Math.min(samples.length,i+frame);let square=0;
    for(let j=i;j<end;j++){const v=samples[j];const a=Math.abs(v);if(a>peak)peak=a;if(a>=.999)clipped++;square+=v*v;sum+=v*v;dc+=v;}
    const rms=Math.sqrt(square/Math.max(1,end-i));frameRms.push(rms);
    if(rms<threshold){silentFrames++;currentSilent+=(end-i)/16000;longestSilent=Math.max(longestSilent,currentSilent);}
    else currentSilent=0;
  }
  const duration=samples.length/16000,totalFrames=frameRms.length;
  const rms=Math.sqrt(sum/Math.max(1,samples.length));
  const silencePercent=totalFrames?Math.round(silentFrames/totalFrames*100):0;
  let leading=0,trailing=0;
  for(const value of frameRms){if(value<threshold)leading+=.02;else break;}
  for(let i=frameRms.length-1;i>=0;i--){if(frameRms[i]<threshold)trailing+=.02;else break;}
  return {
    duration:Number(duration.toFixed(2)),rms:Number(rms.toFixed(4)),peak:Number(peak.toFixed(4)),
    clippingPercent:Number((clipped/Math.max(1,samples.length)*100).toFixed(3)),
    silencePercent,longestSilence:Number(longestSilent.toFixed(2)),
    leadingSilence:Number(Math.min(leading,duration).toFixed(2)),
    trailingSilence:Number(Math.min(trailing,duration).toFixed(2)),
    dcOffset:Number((dc/Math.max(1,samples.length)).toFixed(5))
  };
}
function inspectTranscript(text,duration) {
  const raw=String(text||"").trim();
  const chars=[...raw].filter(c=>/[\p{L}\p{N}]/u.test(c)).length;
  const words=(raw.match(/[\p{L}\p{N}]+/gu)||[]).length;
  const rate=chars/Math.max(duration,.01),flags=[];
  if(!raw)flags.push("Transcript is empty.");
  if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(raw))flags.push("Transcript contains control characters.");
  if(/(.)\1{5,}/u.test(raw))flags.push("Transcript contains an unusually long repeated character sequence.");
  if(duration>0&&chars>0&&rate>24)flags.push("Transcript is unusually long for the audio duration ("+rate.toFixed(1)+" characters/second).");
  if(duration>0&&words>0&&rate<1.2&&duration>2)flags.push("Transcript may be incomplete for the audio duration.");
  return {characters:chars,words,charactersPerSecond:Number(rate.toFixed(2)),flags};
}
async function checkClip(file,text="") {
  const [model,labels,samples]=await Promise.all([getSession(),getLabels(),decode(file)]);
  const metrics=measure(samples),input=model.inputNames[0],output=model.outputNames[0];
  const result=await model.run({[input]:new ort.Tensor("float32",samples,[samples.length])});
  const tensor=result[output]||result[model.outputNames[0]],data=tensor.data,dims=tensor.dims;
  const count=Number(dims[dims.length-1])||521,frames=Math.max(1,Math.floor(data.length/count));
  const means=new Float64Array(count),maxima=new Float32Array(count),coverage=new Uint32Array(count);
  for(let f=0;f<frames;f++)for(let c=0;c<count;c++){
    const score=Number(data[f*count+c])||0;
    means[c]+=score/frames;
    if(score>maxima[c])maxima[c]=score;
    if(score>=.10)coverage[c]++;
  }
  const ranked=Array.from(means,(score,index)=>({name:labels[index]?.name||("Class "+index),score,index,max:Number(maxima[index]||0),coverage:Number((coverage[index]/frames).toFixed(3))})).sort((a,b)=>b.score-a.score);
  const speech=Number(means[0]||0),speechCoverage=Number((coverage[0]/frames).toFixed(3)),speechPeak=Number(maxima[0]||0);
  const eventPattern=/music|singing|musical instrument|laughter|giggle|applause|clapping|explosion|gunshot|siren|alarm|animal|bird|dog|cat|vehicle|car|truck|motorcycle|traffic|wind|rain|water|thunder|crowd|cheering|crying|cough|breathing|snoring|snore|door|footsteps|keyboard|telephone|phone|bell|buzzer|engine|machinery|static|white noise|inside, small room/i;
  const events=ranked.filter(x=>eventPattern.test(x.name)&&(x.max>=.18||x.score>=.10)).sort((a,b)=>b.max-a.max).slice(0,10);
  const strongEvents=events.filter(x=>x.max>=.40||x.score>=.22);
  const transcript=inspectTranscript(text,metrics.duration),flags=[...transcript.flags];
  if(speech<.08&&speechCoverage<.08)flags.push("Low speech confidence; speech may be absent or difficult to detect.");
  if(speechCoverage<.20)flags.push("Speech detected in only "+Math.round(speechCoverage*100)+"% of frames.");
  if(metrics.silencePercent>=45)flags.push("High silence: "+metrics.silencePercent+"%.");
  if(metrics.longestSilence>=.8)flags.push("Long silent gap: "+metrics.longestSilence+" seconds.");
  if(metrics.leadingSilence>=.25)flags.push("Long silence at the beginning: "+metrics.leadingSilence+" seconds.");
  if(metrics.trailingSilence>=.25)flags.push("Long silence at the end: "+metrics.trailingSilence+" seconds.");
  if(metrics.clippingPercent>=.05)flags.push("Possible audio clipping: "+metrics.clippingPercent+"% of samples.");
  if(metrics.rms<.012)flags.push("Very low overall audio level.");
  if(metrics.peak<.04)flags.push("Very low peak level; audio may be almost silent.");
  if(Math.abs(metrics.dcOffset)>.03)flags.push("Possible DC offset in audio.");
  if(metrics.duration<.5)flags.push("Clip is very short.");
  if(metrics.duration>20)flags.push("Clip is unusually long for a single training utterance.");
  if(strongEvents.length)flags.push("Possible non-speech sound: "+strongEvents.map(x=>x.name).join(", ")+".");
  const severe=samples.length<8000||speechCoverage<.025&&speechPeak<.08||metrics.silencePercent>=90||metrics.clippingPercent>=1||!String(text||"").trim();
  const status=severe?"suspicious":flags.length?"review":"clean";
  return {
    status,speech:Number(speech.toFixed(4)),speechCoverage,speechPeak:Number(speechPeak.toFixed(4)),
    silencePercent:metrics.silencePercent,metrics,transcript,
    top:ranked.slice(0,8).map(x=>({name:x.name,score:Number(x.score.toFixed(4)),peak:Number(x.max.toFixed(4)),coverage:x.coverage})),
    soundEvents:events.map(x=>({name:x.name,score:Number(x.score.toFixed(4)),peak:Number(x.max.toFixed(4)),coverage:x.coverage})),
    flags,model:"YAMNet frame analysis + waveform + transcript heuristics · Termux CPU"
  };
}
module.exports={checkClip};
