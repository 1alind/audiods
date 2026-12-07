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
function silence(samples) {
  let silent=0,total=0;
  for(let i=0;i<samples.length;i+=320){const end=Math.min(samples.length,i+320);let sum=0;for(let j=i;j<end;j++)sum+=samples[j]*samples[j];if(Math.sqrt(sum/Math.max(1,end-i))<.006)silent++;total++;}
  return total?Math.round(silent/total*100):0;
}
async function checkClip(file) {
  const [model,labels,samples]=await Promise.all([getSession(),getLabels(),decode(file)]);
  const silencePercent=silence(samples), input=model.inputNames[0], output=model.outputNames[0];
  const result=await model.run({[input]:new ort.Tensor("float32",samples,[samples.length])});
  const tensor=result[output]||result[model.outputNames[0]],data=tensor.data,dims=tensor.dims;
  const count=Number(dims[dims.length-1])||521,frames=Math.max(1,Math.floor(data.length/count)),means=new Float64Array(count);
  for(let f=0;f<frames;f++)for(let c=0;c<count;c++)means[c]+=data[f*count+c]/frames;
  const ranked=Array.from(means,(score,index)=>({name:labels[index]?.name||("Class "+index),score,index})).sort((a,b)=>b.score-a.score);
  const speech=Number(means[0]||0);
  const events=ranked.filter(x=>/^(Music|Singing|Musical instrument|Laughter|Applause|Explosion|Gunshot, gunfire|Sound effect|Siren|Alarm)$/i.test(x.name)&&x.score>=.12);
  const loud=events.some(x=>x.score>=.2),low=speech<.06,quiet=silencePercent>=65;
  const status=(loud||low||quiet)?"suspicious":speech>=.12?"clean":"review",flags=[];
  if(loud)flags.push("Possible background sound: "+events.filter(x=>x.score>=.2).map(x=>x.name).join(", "));
  if(low)flags.push("Speech confidence is low.");
  if(quiet)flags.push("Large silent portion: "+silencePercent+"%.");
  if(!flags.length&&events.length)flags.push("Possible secondary sounds: "+events.map(x=>x.name).join(", "));
  return {status,speech:Number(speech.toFixed(4)),speechCoverage:null,silencePercent,top:ranked.slice(0,5).map(x=>({name:x.name,score:Number(x.score.toFixed(4))})),flags,model:"YAMNet · Termux CPU"};
}
module.exports={checkClip};
