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
  let silentFrames=0,longestSilent=0,currentSilent=0,peak=0,clipped=0,sum=0;
  const frameRms=[];
  for(let i=0;i<samples.length;i+=frame){
    const end=Math.min(samples.length,i+frame);let square=0;
    for(let j=i;j<end;j++){const v=Math.abs(samples[j]);if(v>peak)peak=v;if(v>=.999)clipped++;square+=v*v;sum+=v*v;}
    const rms=Math.sqrt(square/Math.max(1,end-i));frameRms.push(rms);
    if(rms<threshold){silentFrames++;currentSilent+=(end-i)/16000;longestSilent=Math.max(longestSilent,currentSilent);}
    else currentSilent=0;
  }
  const duration=samples.length/16000,totalFrames=frameRms.length;
  const rms=Math.sqrt(sum/Math.max(1,samples.length));
  const silencePercent=totalFrames?Math.round(silentFrames/totalFrames*100):0;
  return {
    duration:Number(duration.toFixed(2)),
    rms:Number(rms.toFixed(4)),
    peak:Number(peak.toFixed(4)),
    clippingPercent:Number((clipped/Math.max(1,samples.length)*100).toFixed(3)),
    silencePercent,
    longestSilence:Number(longestSilent.toFixed(2))
  };
}
async function checkClip(file) {
  const [model,labels,samples]=await Promise.all([getSession(),getLabels(),decode(file)]);
  const metrics=measure(samples),input=model.inputNames[0],output=model.outputNames[0];
  const result=await model.run({[input]:new ort.Tensor("float32",samples,[samples.length])});
  const tensor=result[output]||result[model.outputNames[0]],data=tensor.data,dims=tensor.dims;
  const count=Number(dims[dims.length-1])||521,frames=Math.max(1,Math.floor(data.length/count)),means=new Float64Array(count);
  for(let f=0;f<frames;f++)for(let c=0;c<count;c++)means[c]+=data[f*count+c]/frames;
  const ranked=Array.from(means,(score,index)=>({name:labels[index]?.name||("Class "+index),score,index})).sort((a,b)=>b.score-a.score);
  const speech=Number(means[0]||0);
  const eventPattern=/music|singing|musical instrument|laughter|giggle|applause|clapping|explosion|gunshot|siren|alarm|animal|bird|dog|cat|vehicle|car|truck|motorcycle|traffic|wind|rain|water|thunder|crowd|cheering|crying|cough|breathing|snoring|snore|door|footsteps|keyboard|telephone|phone|bell|buzzer|engine| machinery|static|white noise|inside, small room/i;
  const events=ranked.filter(x=>eventPattern.test(x.name)&&x.score>=.10).slice(0,8);
  const strongEvents=events.filter(x=>x.score>=.22);
  const flags=[];
  if(speech<.08)flags.push("Low speech confidence ("+Math.round(speech*100)+"%).");
  if(metrics.silencePercent>=60)flags.push("High silence: "+metrics.silencePercent+"%.");
  if(metrics.longestSilence>=1)flags.push("Long silent gap: "+metrics.longestSilence+" seconds.");
  if(metrics.clippingPercent>=.1)flags.push("Possible audio clipping: "+metrics.clippingPercent+"% of samples.");
  if(metrics.rms<.012)flags.push("Very low overall audio level.");
  if(metrics.duration<.35)flags.push("Clip is unusually short.");
  if(strongEvents.length)flags.push("Possible non-speech sound: "+strongEvents.map(x=>x.name).join(", ")+".");
  const severe=speech<.035||metrics.silencePercent>=85||metrics.clippingPercent>=1||strongEvents.some(x=>x.score>=.45);
  const status=severe?"suspicious":flags.length?"review":"clean";
  return {
    status,speech:Number(speech.toFixed(4)),speechCoverage:null,
    silencePercent:metrics.silencePercent,metrics,
    top:ranked.slice(0,8).map(x=>({name:x.name,score:Number(x.score.toFixed(4))})),
    soundEvents:events.map(x=>({name:x.name,score:Number(x.score.toFixed(4))})),
    flags,model:"YAMNet + waveform analysis · Termux CPU"
  };
}
module.exports={checkClip};
