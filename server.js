"use strict";

const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { pipeline } = require("node:stream/promises");
const { Readable, Transform } = require("node:stream");
const { pathToFileURL } = require("node:url");
const { checkClip } = require("./lib/auto-check");

const ROOT = __dirname;
const DATA = path.join(ROOT, "data");
const INPUT = path.join(DATA, "input");
const OUTPUT = path.join(DATA, "output");
const VERIFIED_FILE = path.join(OUTPUT, "verified-clips.json");
const AUTO_CHECK_FILE = path.join(OUTPUT, "auto-checks.json");
const YT_SUBTITLE_DIR = path.join(DATA, "youtube-subtitles");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "0.0.0.0";
const HF_REPO = "nobies/myaudio";
const HF_TOKEN_FILE = path.join(DATA, "huggingface-token.txt");
const HF_PATH = "original_audio";
const HF_REVISION = "main";
const HF_API = `https://huggingface.co/api/datasets/${HF_REPO}/tree/${HF_REVISION}/${HF_PATH}?recursive=true&expand=false&limit=1000`;
const app = express();
let autoTask = { running: false, phase: "idle", percent: 0, message: "Ready", current: "", done: 0, total: 0, error: null, updated: Date.now() };
let localCheckTask = { running:false, phase:"idle", percent:0, message:"Ready", done:0, total:0, current:"", error:null, updated:Date.now() };
let youtubeSubtitleTask = { running:false, phase:"idle", percent:0, message:"Ready", done:0, total:0, current:"", results:[], error:null, updated:Date.now() };
let updateTask = { state:"waiting", message:"Automatic updates enabled", checkedAt:null, updatedAt:null, error:null };
let updateRunning = false;
let serverInstance = null;

function setAuto(patch) { autoTask = { ...autoTask, ...patch, updated: Date.now() }; }

for (const dir of [INPUT, OUTPUT, path.join(ROOT, "public")]) {
  require("node:fs").mkdirSync(dir, { recursive: true });
}

let savedHfToken = process.env.HF_TOKEN || "";
try {
  const storedToken = require("node:fs").readFileSync(HF_TOKEN_FILE, "utf8").trim();
  if (storedToken) savedHfToken = storedToken;
} catch {}

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public"), { dotfiles: "deny" }));

function run(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", d => stdout += d);
    child.stderr.on("data", d => stderr += d);
    child.on("error", reject);
    child.on("close", code => code === 0 ? resolve(stdout.trim()) : reject(new Error(stderr.trim() || command + " exited with code " + code)));
  });
}
function stamp(value) {
  const m = String(value).replace(",", ".").match(/^(?:(\d+):)?(\d{2}):(\d{2})\.(\d{3})$/);
  return m ? Number(m[1] || 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000 : NaN;
}
function parseSrt(source) {
  const blocks = source.replace(/^\uFEFF/, "").replace(/\r/g, "").trim().split(/\n\s*\n+/);
  const cues = [];
  for (const block of blocks) {
    const lines = block.split("\n");
    const i = lines.findIndex(line => /(?:\d{2}:)?\d{2}:\d{2}[,.]\d{3}\s*-->\s*(?:\d{2}:)?\d{2}:\d{2}[,.]\d{3}/.test(line));
    if (i < 0) continue;
    const m = lines[i].match(/((?:\d{2}:)?\d{2}:\d{2}[,.]\d{3})\s*-->\s*((?:\d{2}:)?\d{2}:\d{2}[,.]\d{3})/);
    if (!m) continue;
    const start = stamp(m[1]), end = stamp(m[2]);
    const text = lines.slice(i + 1).join(" ").replace(/<[^>]*>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/\s+/g, " ").trim();
    if (text && Number.isFinite(start) && Number.isFinite(end) && end > start) cues.push({ start, end, text });
  }
  if (!cues.length) throw new Error("No valid subtitle cues found in the SRT file.");
  return cues.sort((a, b) => a.start - b.start);
}
function safeName(value) {
  return path.basename(value).replace(/[^\p{L}\p{N}_. -]/gu, "_").replace(/\.+$/g, "") || "recording";
}
function stemOf(file) { return path.basename(file, path.extname(file)); }
function inputFile(name) { return path.join(INPUT, safeName(name)); }
function outputDir(stem) { return path.join(OUTPUT, safeName(stem)); }
async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch { return fallback; }
}
async function writeJson(file, data) {
  const temp = file + ".tmp";
  await fs.writeFile(temp, JSON.stringify(data, null, 2) + "\n");
  await fs.rename(temp, file);
}
async function readVerified() {
  try {
    const data = JSON.parse(await fs.readFile(VERIFIED_FILE, "utf8"));
    if (!data || !Array.isArray(data.clips)) throw new Error("Verified archive is invalid: " + VERIFIED_FILE);
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, clips: [] };
    throw error;
  }
}
async function writeVerified(data) { await writeJson(VERIFIED_FILE, data); }
async function readAutoChecks() {
  const data = await readJson(AUTO_CHECK_FILE, { version: 1, clips: {} });
  if (!data || typeof data.clips !== "object" || Array.isArray(data.clips)) return { version: 1, clips: {} };
  return data;
}
function verifiedKey(stem, id) { return safeName(stem) + "/" + String(id); }
async function verifiedForStem(stem) { const archive = await readVerified(); return archive.clips.filter(item => item.stem === safeName(stem)); }
async function getDuration(file) {
  const raw = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file]);
  const duration = Number(raw);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("Unable to read audio duration.");
  return duration;
}
async function makeWav(source, target, start, end) {
  const temp = target + ".tmp.wav";
  await fs.rm(temp, { force: true });
  try {
    await run("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-y",
      "-ss", start.toFixed(3), "-i", source,
      "-t", (end - start).toFixed(3),
      "-map", "0:a:0", "-vn", "-sn", "-dn",
      "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le",
      "-map_metadata", "-1", "-f", "wav", temp
    ]);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}
function csv(value) { return '"' + String(value ?? "").replace(/"/g, '""') + '"'; }


async function getHuggingFaceFiles() {
  let url = HF_API;
  const entries = [];
  const visited = new Set();
  while (url) {
    if (visited.has(url)) throw new Error("Hugging Face pagination loop detected.");
    visited.add(url);
    const response = await fetch(url, { headers: { "User-Agent": "AudioDS-Termux/1.0" } });
    if (!response.ok) throw new Error("Hugging Face list failed: HTTP " + response.status);
    const page = await response.json();
    if (!Array.isArray(page)) throw new Error("Unexpected Hugging Face file list.");
    entries.push(...page);
    const link = response.headers.get("link") || "";
    const next = link.match(/<([^>]+)>;\s*rel="next"/i);
    url = next ? next[1] : null;
  }
  const files = entries.filter(item =>
    item.type === "file" &&
    typeof item.path === "string" &&
    item.path.startsWith(HF_PATH + "/") &&
    /\.(mp3|srt)$/i.test(item.path)
  );
  const seen = new Set();
  return files.map(item => {
    const name = path.basename(item.path);
    if (!name || name === "." || name === ".." || seen.has(name)) {
      throw new Error("Duplicate or unsafe filename in Hugging Face folder: " + name);
    }
    seen.add(name);
    return { path: item.path, name, size: Number(item.size || 0) };
  });
}
async function downloadHuggingFaceFile(file, onBytes = () => {}) {
  const target = inputFile(file.name);
  const temp = target + ".download";
  const url = "https://huggingface.co/datasets/" + HF_REPO + "/resolve/" + HF_REVISION + "/" +
    file.path.split("/").map(encodeURIComponent).join("/") + "?download=true";
  const response = await fetch(url, { redirect: "follow", headers: { "User-Agent": "AudioDS-Termux/1.0" } });
  if (!response.ok || !response.body) throw new Error(file.name + ": download failed (HTTP " + response.status + ")");
  let received = 0;
  const meter = new Transform({ transform(chunk, _encoding, callback) { received += chunk.length; onBytes(received, file.size || Number(response.headers.get("content-length")) || 0); callback(null, chunk); } });
  try {
    await pipeline(Readable.fromWeb(response.body), meter, require("node:fs").createWriteStream(temp));
    const stat = await fs.stat(temp);
    const expected = file.size || Number(response.headers.get("content-length")) || 0;
    if (expected && stat.size !== expected) throw new Error(file.name + ": size mismatch after download.");
    await fs.rename(temp, target);
    return stat.size;
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}

async function processRecording(job, onProgress = () => {}, speakerId = "speaker_01") {
  const source = inputFile(job.audio);
  const subtitle = inputFile(job.srt);
  const cues = parseSrt(await fs.readFile(subtitle, "utf8"));
  const duration = await getDuration(source);
  const sourceStat = await fs.stat(source);
  const dir = outputDir(job.stem);
  await fs.mkdir(dir, { recursive: true });
  const manifestPath = path.join(dir, "segments.json");
  const old = await readJson(manifestPath, { segments: [] });
  const previous = new Map((old.segments || []).map(item => [item.id, item]));
  const deletedSegments = Array.isArray(old.deletedSegments) ? old.deletedSegments : [];
  const archive = await readVerified();
  const archivedIds = new Set(archive.clips.filter(item => item.stem === safeName(job.stem)).map(item => item.id));
  const segments = [];
  let created = 0, reused = 0, skipped = 0;
  for (let i = 0; i < cues.length; i++) {
    const cue = cues[i], id = String(i + 1).padStart(5, "0"), wav = id + ".wav", target = path.join(dir, wav);
    if (archivedIds.has(id) || cue.end > duration + 0.15 || deletedSegments.some(item => item.start === cue.start && item.end === cue.end && item.text === cue.text)) { skipped++; onProgress(i + 1, cues.length); continue; }
    const prev = previous.get(id);
    const same = prev && old.sourceSize === sourceStat.size && old.sourceMtimeMs === sourceStat.mtimeMs && prev.text === cue.text && Math.abs(prev.start - cue.start) < 0.001 && Math.abs(prev.end - cue.end) < 0.001;
    const exists = await fs.stat(target).then(stat => stat.isFile()).catch(() => false);
    if (!exists || !same) { await makeWav(source, target, cue.start, cue.end); created++; }
    else reused++;
    segments.push({ id, wav, start: cue.start, end: cue.end, text: cue.text, state: same ? prev.state : "pending" });
    onProgress(i + 1, cues.length);
  }
  await writeJson(manifestPath, {
    source: job.audio, sourceSize: sourceStat.size, sourceMtimeMs: sourceStat.mtimeMs,
    speaker_id: speakerId || old.speaker_id || "speaker_01", language: old.language || "und", sample_rate: 24000, channels: 1,
    deletedSegments, updated: new Date().toISOString(), segments
  });
  return { stem: job.stem, total: segments.length, created, reused, skipped };
}
async function migrateLegacyVerified() {
  const archive = await readVerified();
  const known = new Set(archive.clips.map(item => verifiedKey(item.stem, item.id)));
  let changed = false;
  for (const item of await allManifests()) {
    const stem = path.basename(path.dirname(item.file)), data = item.data;
    const keep = [];
    for (const segment of data.segments || []) {
      if (segment.state !== "verified") { keep.push(segment); continue; }
      const key = verifiedKey(stem, segment.id);
      if (!known.has(key)) {
        archive.clips.push({ stem, id: segment.id, wav: segment.wav, start: segment.start, end: segment.end, text: segment.text,
          speaker_id: data.speaker_id || "speaker_01", language: data.language || "und", source: data.source, verifiedAt: new Date().toISOString() });
        known.add(key);
      }
      changed = true;
    }
    if (keep.length !== (data.segments || []).length) {
      data.segments = keep;
      data.updated = new Date().toISOString();
      await writeJson(item.file, data);
    }
  }
  if (changed) await writeVerified(archive);
}
async function allManifests() {
  const dirs = await fs.readdir(OUTPUT, { withFileTypes: true }).catch(() => []);
  const items = [];
  for (const dir of dirs) {
    if (!dir.isDirectory()) continue;
    const file = path.join(OUTPUT, dir.name, "segments.json");
    const data = await readJson(file, null);
    if (data) items.push({ file, data });
  }
  return items;
}
async function buildMetadata(targetFile = path.join(OUTPUT, "metadata.csv"), prefix = "") {
  const rows = [["file_name", "text", "speaker_id", "language", "source_file", "start", "end", "duration", "sample_rate", "channels"]];
  const archive = await readVerified();
  for (const clip of archive.clips) {
    const relative = path.join(clip.stem, path.basename(clip.wav)).split(path.sep).join("/");
    rows.push([
      prefix + relative, clip.text, clip.speaker_id || "speaker_01", clip.language || "und", clip.source,
      Number(clip.start).toFixed(3), Number(clip.end).toFixed(3),
      (Number(clip.end) - Number(clip.start)).toFixed(3), 24000, 1
    ]);
  }
  await fs.writeFile(targetFile, rows.map(row => row.map(csv).join(",")).join("\n") + "\n");
  return rows.length - 1;
}
async function listJobs() {
  const names = await fs.readdir(INPUT).catch(() => []);
  const mp3s = names.filter(name => /\.mp3$/i.test(name));
  const srts = new Set(names.filter(name => /\.srt$/i.test(name)).map(name => stemOf(name).toLocaleLowerCase()));
  const jobs = [];
  for (const audio of mp3s) {
    const stem = stemOf(audio);
    const srt = names.find(name => /\.srt$/i.test(name) && stemOf(name).toLocaleLowerCase() === stem.toLocaleLowerCase());
    const manifest = await readJson(path.join(outputDir(stem), "segments.json"), null);
    const segments = manifest?.segments || [];
    const archived = await verifiedForStem(stem);
    jobs.push({
      stem, audio, srt: srt || null, ready: srts.has(stem.toLocaleLowerCase()),
      count: segments.length + archived.length,
      verified: archived.length,
      pending: segments.length,
      processed: !!manifest
    });
  }
  return jobs.sort((a, b) => a.audio.localeCompare(b.audio));
}


app.get("/api/hf/status", async (_req, res) => {
  const archive = await readVerified();
  res.json({ configured: !!savedHfToken, repo: HF_REPO, verified: archive.clips.length });
});
app.post("/api/hf/token", async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!/^hf_[A-Za-z0-9_-]{10,}$/.test(token)) return res.status(400).json({ error: "Enter a valid-looking Hugging Face token beginning with hf_." });
  try {
    await fs.writeFile(HF_TOKEN_FILE, token + "\n", { encoding: "utf8", mode: 0o600 });
    await fs.chmod(HF_TOKEN_FILE, 0o600);
    savedHfToken = token;
    res.json({ ok: true, configured: true });
  } catch (error) { res.status(500).json({ error: "Could not save the token on this device: " + error.message }); }
});
app.delete("/api/hf/token", async (_req, res) => {
  try { await fs.rm(HF_TOKEN_FILE, { force: true }); savedHfToken = ""; res.json({ ok: true, configured: false }); }
  catch (error) { res.status(500).json({ error: "Could not remove the saved token: " + error.message }); }
});
app.post("/api/hf/upload", async (_req, res) => {
  if (!savedHfToken) return res.status(400).json({ error: "Add your Hugging Face write token in the website settings first." });
  try {
    const archive = await readVerified();
    const files = [];
    for (const segment of archive.clips) {
      const local = path.join(outputDir(segment.stem), path.basename(segment.wav));
      const exists = await fs.stat(local).then(s => s.isFile()).catch(() => false);
      if (exists) files.push({ path: "verified_clips/" + segment.stem + "/" + path.basename(segment.wav), content: pathToFileURL(local) });
    }
    if (!files.length) return res.status(400).json({ error: "There are no verified WAV clips to upload." });
    const count = files.length;
    const uploadMetadataPath = path.join(OUTPUT, "hf-metadata.csv");
    await buildMetadata(uploadMetadataPath, "verified_clips/");
    files.push({ path: "verified_clips/metadata.csv", content: pathToFileURL(uploadMetadataPath) });
    const { uploadFiles } = await import("@huggingface/hub");
    await uploadFiles({ repo: { type: "dataset", name: HF_REPO }, accessToken: savedHfToken, files });
    res.json({ ok: true, uploaded: count, repo: HF_REPO, folder: "verified_clips" });
  } catch (error) {
    console.error("Hugging Face upload failed:", error);
    res.status(500).json({ error: error.message || "Hugging Face upload failed." });
  }
});
app.get("/api/hf/files", async (_req, res) => {
  try {
    const files = await getHuggingFaceFiles();
    const local = await Promise.all(files.map(async file => {
      const stat = await fs.stat(inputFile(file.name)).catch(() => null);
      return { ...file, downloaded: !!stat && (!file.size || stat.size === file.size) };
    }));
    res.json({ repo: HF_REPO, folder: HF_PATH, total: files.length, downloaded: local.filter(f => f.downloaded).length, files: local });
  } catch (error) {
    res.status(502).json({ error: error.message });
  }
});
app.get("/api/auto/status", (_req, res) => res.json(autoTask));
app.post("/api/auto/start", (_req, res) => {
  if (autoTask.running) return res.status(409).json({ error: "An automatic run is already in progress." });
  setAuto({ running: true, phase: "starting", percent: 0, message: "Preparing source list…", current: "", done: 0, total: 0, error: null });
  res.status(202).json({ ok: true, task: autoTask });
  (async () => {
    try {
      const files = await getHuggingFaceFiles();
      if (!files.length) throw new Error("No MP3 or SRT files found in the Hugging Face folder.");
      const downloaded = [], skipped = [];
      setAuto({ phase: "downloading", percent: 1, message: "Found " + files.length + " source files. Downloading MP3 and SRT…", total: files.length, done: 0 });
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const target = inputFile(file.name);
        const stat = await fs.stat(target).catch(() => null);
        if (stat && file.size && stat.size === file.size) skipped.push(file.name);
        else {
          setAuto({ phase: "downloading", current: file.name, message: "Downloading " + file.name, percent: Math.round(45 * i / files.length) });
          await downloadHuggingFaceFile(file, (received, totalBytes) => {
            const fraction = totalBytes ? Math.min(1, received / totalBytes) : 0;
            setAuto({ current: file.name, percent: Math.round(45 * (i + fraction) / files.length), message: "Downloading " + file.name + (totalBytes ? " · " + Math.round(fraction * 100) + "%" : "") });
          });
          downloaded.push(file.name);
        }
        setAuto({ done: i + 1, percent: Math.round(45 * (i + 1) / files.length), current: file.name });
      }
      const hfAudioNames = new Set(files.filter(file => /\.mp3$/i.test(file.name)).map(file => file.name.toLowerCase()));
      const sourceJobs = (await listJobs()).filter(job => hfAudioNames.has(job.audio.toLowerCase()));
      const ready = sourceJobs.filter(job => job.ready);
      const missing = sourceJobs.filter(job => !job.ready);
      if (!ready.length) throw new Error("Downloaded the source files, but no matching MP3 + SRT pairs were found.");
      let completed = 0;
      const failed = [];
      setAuto({ phase: "processing", percent: 46, message: "Download complete. Processing " + ready.length + " matched recordings…", current: "", done: 0, total: ready.length });
      for (const job of ready) {
        setAuto({ current: job.stem, message: "Preparing " + job.stem, percent: Math.round(45 + 55 * completed / ready.length) });
        try {
          await processRecording(job, (index, count) => {
            const fraction = count ? index / count : 1;
            setAuto({ percent: Math.min(99, Math.round(45 + 55 * (completed + fraction) / ready.length)), message: "Creating WAV clips: " + job.stem + " · " + index + "/" + count });
          });
        } catch (error) {
          failed.push({ stem: job.stem, error: error.message });
        }
        completed++;
        setAuto({ done: completed, percent: Math.round(45 + 55 * completed / ready.length), message: "Processed " + completed + " of " + ready.length + " recordings." + (failed.length ? " · " + failed.length + " failed" : "") });
      }
      const verified = await buildMetadata();
      const summary = "Finished. " + downloaded.length + " downloaded, " + skipped.length + " already present, " + (completed - failed.length) + " processed, " + failed.length + " failed, " + missing.length + " without a matching pair, " + verified + " verified clips in metadata.";
      setAuto({ running: false, phase: failed.length || missing.length ? "complete_with_errors" : "complete", percent: 100, current: "", error: failed.length ? failed.map(item => item.stem + ": " + item.error).join(" | ") : null, message: summary });
    } catch (error) {
      console.error("AudioDS auto-run failed:", error);
      setAuto({ running: false, phase: "error", error: error.message, message: error.message, current: "" });
    }
  })();
});
app.post("/api/hf/download", async (_req, res) => {
  res.status(410).json({ error: "Use the automatic Download & process workflow." });
});

app.get("/api/status", async (_req, res) => {
  res.json({ ok: true, jobs: await listJobs(), metadata: "/api/metadata.csv" });
});
app.post("/api/process/:stem", async (req, res) => {
  const stem = safeName(req.params.stem);
  const job = (await listJobs()).find(item => item.stem === stem);
  if (!job || !job.srt) return res.status(404).json({ error: "Matching MP3 and SRT pair not found." });
  try {
    const result = await processRecording(job, () => {}, req.body?.speaker_id);
    const verified = await buildMetadata();
    requestLocalAutoCheck();
    res.json({ ok: true, ...result, verified });
  } catch (error) { res.status(500).json({ error: error.message }); }
});
app.get("/api/review/next", async (req, res) => {
  try {
    const items = await allManifests();
    const checks = await readAutoChecks();
    const queue = [];
    for (const item of items) {
      const stem = path.basename(path.dirname(item.file));
      for (const segment of item.data.segments || []) {
        if (segment.state === "verified") continue;
        queue.push({
          stem, id: segment.id, segment,
          speaker_id: item.data.speaker_id || "speaker_01",
          language: item.data.language || "und",
          source: item.data.source,
          updated: item.data.updated || "",
          autoCheck: (() => { const check = checks.clips[verifiedKey(stem, segment.id)]; return check && Math.abs(Number(check.start) - Number(segment.start)) < 0.001 && Math.abs(Number(check.end) - Number(segment.end)) < 0.001 ? check : null; })()
        });
      }
    }
    queue.sort((a,b) => (a.stem + "/" + a.id).localeCompare(b.stem + "/" + b.id));
    const after = String(req.query.after || "");
    const index = after ? queue.findIndex(item => (item.stem + "/" + item.id).localeCompare(after) > 0) : 0;
    const nextIndex = index < 0 ? queue.length : index;
    res.json({
      total: queue.length,
      position: nextIndex < queue.length ? nextIndex + 1 : queue.length,
      clip: nextIndex < queue.length ? queue[nextIndex] : null
    });
  } catch (error) {
    res.status(500).json({ error: error.message || "Unable to load next clip." });
  }
});


let localCheckRequested = false;
function requestLocalAutoCheck() {
  if (localCheckTask.running) { localCheckRequested = true; return; }
  setImmediate(() => runLocalAutoCheck());
}
async function runLocalAutoCheck() {
  if(localCheckTask.running) { localCheckRequested = true; return; }
  localCheckTask={running:true,phase:"preparing",percent:0,message:"Preparing local model…",done:0,total:0,current:"",error:null,updated:Date.now()};
  try {
    const manifests=await allManifests(),archive=await readVerified(),store=await readAutoChecks(),all=new Map(),queue=[];
    for(const item of manifests){
      const stem=path.basename(path.dirname(item.file));
      for(const segment of item.data.segments||[])all.set(verifiedKey(stem,segment.id),{stem,segment});
    }
    for(const clip of archive.clips||[]){
      const stem=safeName(clip.stem),segment={id:clip.id,wav:clip.wav,start:clip.start,end:clip.end,text:clip.text};
      all.set(verifiedKey(stem,segment.id),{stem,segment});
    }
    for(const item of all.values()){
      const segment=item.segment,old=store.clips[verifiedKey(item.stem,segment.id)];
      const sameTiming=old&&Math.abs(Number(old.start)-Number(segment.start))<.001&&Math.abs(Number(old.end)-Number(segment.end))<.001;
      if(sameTiming&&old.manuallyMarkedClean)continue;
      if(old&&old.checkVersion===3&&sameTiming&&old.status!=="error")continue;
      queue.push(item);
    }
    localCheckTask.total=queue.length;
    if(!queue.length){localCheckTask.phase="complete";localCheckTask.message="All clips already have current checks.";return;}
    for(const item of queue){
      localCheckTask.current=item.stem+" #"+item.segment.id;
      const file=path.join(outputDir(item.stem),path.basename(item.segment.wav||""));
      let result;
      try{localCheckTask.phase="checking";localCheckTask.message="Running YAMNet locally in Termux…";result=await checkClip(file,item.segment.text);}
      catch(error){result={status:"error",speech:0,speechCoverage:null,silencePercent:0,top:[],flags:[error.message],model:"YAMNet + waveform + transcript heuristics · Termux CPU"};}
      store.clips[verifiedKey(item.stem,item.segment.id)]={start:Number(item.segment.start),end:Number(item.segment.end),checkVersion:3,...result,checkedAt:new Date().toISOString()};
      await writeJson(AUTO_CHECK_FILE,store);
      localCheckTask.done++;localCheckTask.percent=Math.round(localCheckTask.done/queue.length*100);
      localCheckTask.message="Checked "+localCheckTask.done+" / "+queue.length;
      localCheckTask.updated=Date.now();
    }
    localCheckTask.phase="complete";localCheckTask.percent=100;localCheckTask.message="Automatic checks complete.";
  } catch(error){localCheckTask.phase="error";localCheckTask.error=error.message;localCheckTask.message=error.message;}
  finally{
    localCheckTask.running=false;localCheckTask.updated=Date.now();
    if(localCheckRequested){localCheckRequested=false;setImmediate(()=>runLocalAutoCheck());}
  }
}
app.get("/api/auto-check/report",async(_req,res)=>{
  try{
    const store=await readAutoChecks(),clips=store.clips||{},results=Object.entries(clips).map(([key,value])=>({key,...value}));
    const counts={clean:0,suspicious:0,review:0,error:0};
    for(const item of results)if(Object.prototype.hasOwnProperty.call(counts,item.status))counts[item.status]++;
    results.sort((a,b)=>a.key.localeCompare(b.key,undefined,{numeric:true}));
    res.json({total:results.length,counts,results});
  }catch(error){res.status(500).json({error:error.message||"Unable to build automatic check report."})}
});
app.get("/api/auto-check/status",(_req,res)=>res.json(localCheckTask));
app.post("/api/auto-check/run",(_req,res)=>{
  if(!localCheckTask.running)runLocalAutoCheck();
  res.json({ok:true,running:localCheckTask.running||true});
});

app.post("/api/auto-check/:stem/:id/mark-clean", async (req, res) => {
  try {
    const stem=safeName(req.params.stem);
    const rawId=String(req.params.id||"").replace(/\.wav$/i,"");
    if(!/^\d{1,5}$/.test(rawId))return res.status(400).json({error:"Invalid clip ID."});
    const id=rawId.padStart(5,"0");
    const key=verifiedKey(stem,id),store=await readAutoChecks(),check=store.clips[key];
    if(!check)return res.status(404).json({error:"Run the automatic check for this clip first."});
    const manifest=await readJson(path.join(outputDir(stem),"segments.json"),null);
    const pending=(manifest?.segments||[]).find(item=>item.id===id);
    const archived=(await readVerified()).clips.find(item=>item.stem===stem&&item.id===id);
    const segment=pending||archived;
    if(!segment)return res.status(404).json({error:"Clip not found."});
    if(Math.abs(Number(check.start)-Number(segment.start))>=.001||Math.abs(Number(check.end)-Number(segment.end))>=.001)
      return res.status(409).json({error:"Clip timing changed. Run the automatic check again first."});
    store.clips[key]={...check,status:"clean",manuallyMarkedClean:true,manuallyMarkedAt:new Date().toISOString()};
    await writeJson(AUTO_CHECK_FILE,store);
    res.json({ok:true,check:store.clips[key]});
  }catch(error){res.status(500).json({error:error.message||"Unable to mark clip clean."})}
});
app.get("/api/auto-check/:stem/:id", async (req, res) => {
  try {
    const stem = safeName(req.params.stem), id = String(req.params.id || "");
    if (!/^\d{5}$/.test(id)) return res.status(400).json({ error: "Invalid clip ID." });
    const store = await readAutoChecks();
    res.json({ check: store.clips[verifiedKey(stem, id)] || null });
  } catch (error) {
    res.status(500).json({ error: error.message || "Unable to read automatic check." });
  }
});
app.post("/api/auto-check", async (req, res) => {
  try {
    const stem = safeName(req.body?.stem), id = String(req.body?.id || "");
    const start = Number(req.body?.start), end = Number(req.body?.end);
    if (!/^\d{5}$/.test(id) || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
      return res.status(400).json({ error: "Invalid clip identity or timestamps." });
    }
    const result = req.body?.result;
    if (!result || !["clean", "suspicious", "review", "error"].includes(result.status)) {
      return res.status(400).json({ error: "Invalid automatic check result." });
    }
    const store = await readAutoChecks();
    store.clips[verifiedKey(stem, id)] = {
      start, end, status: result.status,
      speech: Number(result.speech) || 0,
      silencePercent: Number(result.silencePercent) || 0,
      speechCoverage: result.speechCoverage == null ? null : Number(result.speechCoverage),
      top: Array.isArray(result.top) ? result.top.slice(0, 6) : [],
      flags: Array.isArray(result.flags) ? result.flags.slice(0, 8) : [],
      checkedAt: new Date().toISOString(),
      model: "YAMNet"
    };
    await writeJson(AUTO_CHECK_FILE, store);
    res.json({ ok: true, check: store.clips[verifiedKey(stem, id)] });
  } catch (error) {
    res.status(500).json({ error: error.message || "Unable to save automatic check." });
  }
});
app.get("/api/clips/:stem", async (req, res) => {
  const file = path.join(outputDir(req.params.stem), "segments.json");
  const data = await readJson(file, null);
  if (!data) return res.status(404).json({ error: "No processed clips yet." });
  const archived = await verifiedForStem(req.params.stem);
  res.json({ ...data, verifiedCount: archived.length });
});
app.get("/api/wav/:stem/:file", (req, res) => {
  const stem = safeName(req.params.stem), file = path.basename(req.params.file);
  if (!/^\d{5}\.wav$/.test(file)) return res.sendStatus(400);
  res.sendFile(path.join(outputDir(stem), file), error => { if (error && !res.headersSent) res.sendStatus(404); });
});

app.get("/api/waveform/:stem/:file", async (req,res) => {
  try {
    const stem=safeName(req.params.stem), file=path.basename(req.params.file);
    if (!/^\d{5}\.wav$/.test(file)) return res.status(400).json({error:"Invalid clip file."});
    const target=path.join(outputDir(stem),file);
    const child=spawn("ffmpeg",["-hide_banner","-loglevel","error","-i",target,"-f","s16le","-acodec","pcm_s16le","-ac","1","-ar","8000","pipe:1"],{stdio:["ignore","pipe","pipe"]});
    const chunks=[];let error="";
    child.stdout.on("data",chunk=>chunks.push(chunk));
    child.stderr.on("data",chunk=>error+=chunk.toString());
    const code=await new Promise((resolve,reject)=>{child.on("error",reject);child.on("close",resolve);});
    if(code!==0) throw new Error(error||"Unable to decode waveform.");
    const pcm=Buffer.concat(chunks), samples=Math.floor(pcm.length/2), count=240, peaks=[];
    for(let i=0;i<count;i++){const from=Math.floor(i*samples/count),to=Math.max(from+1,Math.floor((i+1)*samples/count));let peak=0;for(let j=from;j<to&&j<samples;j++)peak=Math.max(peak,Math.abs(pcm.readInt16LE(j*2))/32768);peaks.push(Number(peak.toFixed(3)));}
    res.json({peaks,duration:samples/8000});
  } catch(error){res.status(500).json({error:error.message||"Waveform generation failed."});}
});
app.delete("/api/clips/:stem/:id", async (req, res) => {
  try {
    const stem = safeName(req.params.stem);
    if (!/^\d{5}$/.test(req.params.id)) return res.status(400).json({ error: "Invalid clip ID." });
    const manifestPath = path.join(outputDir(stem), "segments.json");
    const data = await readJson(manifestPath, null);
    if (!data) return res.status(404).json({ error: "Recording has not been processed." });
    const index = (data.segments || []).findIndex(item => item.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: "Clip not found." });
    const [segment] = data.segments.splice(index, 1);
    data.deletedSegments = Array.isArray(data.deletedSegments) ? data.deletedSegments : [];
    data.deletedSegments.push({ ...segment, deletedAt: new Date().toISOString() });
    await fs.rm(path.join(outputDir(stem), path.basename(segment.wav)), { force: true });
    data.updated = new Date().toISOString();
    await writeJson(manifestPath, data);
    const verified = await buildMetadata();
    res.json({ ok: true, deleted: req.params.id, remaining: data.segments.length, verified });
  } catch (error) { res.status(500).json({ error: error.message || "Unable to delete clip." }); }
});
app.get("/api/clips/:stem/:id/details", async (req, res) => {
  try {
    const stem = safeName(req.params.stem), id = String(req.params.id || "");
    if (!/^\d{5}$/.test(id)) return res.status(400).json({ error: "Invalid clip ID." });
    const data = await readJson(path.join(outputDir(stem), "segments.json"), null);
    if (!data) return res.status(404).json({ error: "Recording not found." });
    let segment = (data.segments || []).find(item => item.id === id), verified = false;
    if (!segment) {
      segment = (await readVerified()).clips.find(item => item.stem === stem && item.id === id);
      verified = !!segment;
    }
    if (!segment) return res.status(404).json({ error: "Clip not found." });
    res.json({ segment, verified });
  } catch (error) { res.status(500).json({ error: error.message || "Unable to load clip." }); }
});
app.delete("/api/clips/:stem/:id/permanent", async (req, res) => {
  try {
    const stem = safeName(req.params.stem), id = String(req.params.id || "");
    if (!/^\d{5}$/.test(id)) return res.status(400).json({ error: "Invalid clip ID." });
    const manifestPath = path.join(outputDir(stem), "segments.json");
    const data = await readJson(manifestPath, null);
    if (!data) return res.status(404).json({ error: "Recording not found." });
    const archive = await readVerified();
    const pendingIndex = (data.segments || []).findIndex(item => item.id === id);
    const archivedIndex = archive.clips.findIndex(item => item.stem === stem && item.id === id);
    const deletedIndex = (data.deletedSegments || []).findIndex(item => item.id === id);
    if (pendingIndex < 0 && archivedIndex < 0 && deletedIndex < 0) return res.status(404).json({ error: "Clip not found." });
    if (pendingIndex >= 0) data.segments.splice(pendingIndex, 1);
    if (deletedIndex >= 0) data.deletedSegments.splice(deletedIndex, 1);
    if (archivedIndex >= 0) archive.clips.splice(archivedIndex, 1);
    await fs.rm(path.join(outputDir(stem), id + ".wav"), { force: true });
    const checks = await readAutoChecks();
    delete checks.clips[verifiedKey(stem, id)];
    await writeJson(AUTO_CHECK_FILE, checks);
    await writeJson(manifestPath, { ...data, updated: new Date().toISOString() });
    await writeVerified(archive);
    const verified = await buildMetadata();
    res.json({ ok: true, deleted: id, verified });
  } catch (error) { res.status(500).json({ error: error.message || "Unable to permanently delete clip." }); }
});
app.post("/api/clips/:stem/:id/preview", async (req, res) => {
  let previewFile = "";
  try {
    const stem = safeName(req.params.stem), id = String(req.params.id || "");
    if (!/^\d{5}$/.test(id)) return res.status(400).json({ error: "Invalid clip ID." });
    const data = await readJson(path.join(outputDir(stem), "segments.json"), null);
    if (!data) return res.status(404).json({ error: "Recording not found." });
    const pending = (data.segments || []).find(item => item.id === id);
    const archived = pending ? null : (await readVerified()).clips.find(item => item.stem === stem && item.id === id);
    if (!pending && !archived) return res.status(404).json({ error: "Clip not found." });
    const start = Number(req.body?.start), end = Number(req.body?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return res.status(400).json({ error: "Enter valid times. End must be after start." });
    const source = inputFile(data.source);
    const duration = await getDuration(source);
    if (end > duration) return res.status(400).json({ error: "End time exceeds audio duration (" + duration.toFixed(2) + " seconds)." });
    previewFile = path.join(os.tmpdir(), "audiods-preview-" + process.pid + "-" + Date.now() + "-" + Math.random().toString(36).slice(2) + ".wav");
    await makeWav(source, previewFile, start, end);
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Cache-Control", "no-store");
    res.sendFile(previewFile, error => { fs.rm(previewFile, { force: true }).catch(() => {}); if (error && !res.headersSent) res.sendStatus(500); });
  } catch (error) {
    if (previewFile) await fs.rm(previewFile, { force: true }).catch(() => {});
    if (!res.headersSent) res.status(500).json({ error: error.message || "Unable to generate preview." });
  }
});
app.patch("/api/clips/:stem/:id/edit", async (req, res) => {
  try {
    const stem = safeName(req.params.stem), id = String(req.params.id || "");
    if (!/^\d{5}$/.test(id)) return res.status(400).json({ error: "Invalid clip ID." });
    const manifestPath = path.join(outputDir(stem), "segments.json");
    const data = await readJson(manifestPath, null);
    if (!data) return res.status(404).json({ error: "Recording has not been processed." });
    let segment = (data.segments || []).find(item => item.id === id), archived = false;
    const archive = await readVerified();
    if (!segment) {
      segment = archive.clips.find(item => item.stem === stem && item.id === id);
      archived = !!segment;
    }
    if (!segment) return res.status(404).json({ error: "Clip not found." });
    const start = Number(req.body?.start), end = Number(req.body?.end);
    const text = String(req.body?.text ?? "").trim();
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return res.status(400).json({ error: "Enter valid times. End must be after start." });
    if (!text || text.length > 2000) return res.status(400).json({ error: "Text must contain 1 to 2000 characters." });
    const source = inputFile(data.source);
    const duration = await getDuration(source);
    if (end > duration) return res.status(400).json({ error: "End time exceeds audio duration (" + duration.toFixed(2) + " seconds)." });
    if (Math.abs(start - Number(segment.start)) > 0.001 || Math.abs(end - Number(segment.end)) > 0.001) {
      await makeWav(source, path.join(outputDir(stem), segment.wav), start, end);
    }
    segment.start = start; segment.end = end; segment.text = text;
    if (archived) await writeVerified(archive);
    data.updated = new Date().toISOString();
    await writeJson(manifestPath, data);
    const checks = await readAutoChecks();
    delete checks.clips[verifiedKey(stem, id)];
    await writeJson(AUTO_CHECK_FILE, checks);
    const verified = await buildMetadata();
    requestLocalAutoCheck();
    res.json({ ok: true, segment, updated: data.updated, verified });
  } catch (error) { res.status(500).json({ error: error.message || "Unable to update clip." }); }
});
app.patch("/api/clips/:stem/:id", async (req, res) => {
  try {
    const stem = safeName(req.params.stem), id = req.params.id;
    if (!/^\d{5}$/.test(id)) return res.status(400).json({ error: "Invalid clip ID." });
    const file = path.join(outputDir(stem), "segments.json");
    const data = await readJson(file, null);
    if (!data) return res.sendStatus(404);
    const archive = await readVerified();
    const key = verifiedKey(stem, id);
    const archivedIndex = archive.clips.findIndex(item => verifiedKey(item.stem, item.id) === key);
    if (req.body?.state === "verified") {
      const index = (data.segments || []).findIndex(item => item.id === id);
      if (index < 0) return res.status(404).json({ error: "Clip not found in review queue." });
      const [segment] = data.segments.splice(index, 1);
      if (archivedIndex < 0) archive.clips.push({
        stem, id, wav: segment.wav, start: segment.start, end: segment.end, text: segment.text,
        speaker_id: data.speaker_id || "speaker_01", language: data.language || "und", source: data.source,
        verifiedAt: new Date().toISOString()
      });
      await writeVerified(archive);
    } else if (req.body?.state === "pending") {
      if (archivedIndex < 0) return res.status(404).json({ error: "Verified clip not found." });
      const [segment] = archive.clips.splice(archivedIndex, 1);
      data.segments = [...(data.segments || []), { id, wav: segment.wav, start: segment.start, end: segment.end, text: segment.text, state: "pending" }].sort((a,b) => a.id.localeCompare(b.id));
      await writeVerified(archive);
    } else return res.status(400).json({ error: "Invalid review state." });
    data.updated = new Date().toISOString();
    await writeJson(file, data);
    const verified = await buildMetadata();
    res.json({ ok: true, state: req.body.state, verified });
  } catch (error) { res.status(500).json({ error: error.message || "Unable to update verification." }); }
});

app.post("/api/clips/:stem/:id/restore", async (req, res) => {
  try {
    const stem = safeName(req.params.stem);
    if (!/^\d{5}$/.test(req.params.id)) return res.status(400).json({ error: "Invalid clip ID." });
    const manifestPath = path.join(outputDir(stem), "segments.json");
    const data = await readJson(manifestPath, null);
    if (!data) return res.status(404).json({ error: "Recording not found." });
    const index = (data.deletedSegments || []).findIndex(item => item.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: "Deleted clip is no longer available to restore." });
    const segment = data.deletedSegments[index];
    const source = inputFile(data.source);
    await makeWav(source, path.join(outputDir(stem), segment.wav), Number(segment.start), Number(segment.end));
    data.deletedSegments.splice(index, 1);
    data.segments = [...(data.segments || []), { ...segment, state: "pending" }].sort((a,b) => a.id.localeCompare(b.id));
    data.updated = new Date().toISOString();
    await writeJson(manifestPath, data);
    const verified = await buildMetadata();
    res.json({ ok: true, restored: segment.id, remainingDeleted: data.deletedSegments.length, verified });
  } catch (error) { res.status(500).json({ error: error.message || "Unable to restore clip." }); }
});
app.patch("/api/recordings/:stem/speaker", async (req, res) => {
  const stem = safeName(req.params.stem);
  const file = path.join(outputDir(stem), "segments.json");
  const data = await readJson(file, null);
  if (!data) return res.status(404).json({ error: "Recording not found." });
  const speaker = String(req.body?.speaker_id || "").trim();
  const language = String(req.body?.language || "und").trim();
  if (!/^[\p{L}\p{N}_-]{1,64}$/u.test(speaker)) return res.status(400).json({ error: "Speaker ID may contain letters, numbers, _ and - (1-64 characters)." });
  if (!/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/i.test(language)) return res.status(400).json({ error: "Use a language code such as ar, en, kmr or ar-IQ." });
  data.speaker_id = speaker;
  data.language = language;
  data.updated = new Date().toISOString();
  await writeJson(file, data);
  const archive = await readVerified();
  for (const clip of archive.clips) if (clip.stem === stem) { clip.speaker_id = speaker; clip.language = language; }
  await writeVerified(archive);
  await buildMetadata();
  res.json({ ok: true, speaker_id: speaker, language });
});
app.get("/api/clips/:stem/:id/quality", async (req, res) => {
  try {
    const stem = safeName(req.params.stem);
    const data = await readJson(path.join(outputDir(stem), "segments.json"), null);
    const segment = data?.segments?.find(item => item.id === req.params.id);
    if (!segment) return res.status(404).json({ error: "Clip not found." });
    const file = path.join(outputDir(stem), path.basename(segment.wav));
    const duration = Number((await run("ffprobe", ["-v","error","-show_entries","format=duration","-of","default=noprint_wrappers=1:nokey=1",file])).trim());
    const child = spawn("ffmpeg", ["-hide_banner","-nostats","-i",file,"-af","volumedetect,silencedetect=noise=-45dB:d=0.12","-f","null","-"], {stdio:["ignore","ignore","pipe"]});
    let log = "";
    child.stderr.on("data", chunk => log += chunk.toString());
    const code = await new Promise((resolve,reject)=>{child.on("error",reject);child.on("close",resolve);});
    if (code !== 0) throw new Error("Audio analysis failed.");
    const mean = Number((log.match(/mean_volume:\s*(-?[\d.]+) dB/) || [])[1]);
    const peak = Number((log.match(/max_volume:\s*(-?[\d.]+) dB/) || [])[1]);
    const silence = [...log.matchAll(/silence_(start|end):\s*([\d.]+)/g)].map(m=>({kind:m[1],time:Number(m[2])}));
    const issues = [];
    if (duration < 1) issues.push("Very short clip (under 1 second).");
    if (duration > 15) issues.push("Long clip (over 15 seconds); consider splitting.");
    if (Number.isFinite(mean) && mean < -35) issues.push("Audio level is very low.");
    if (Number.isFinite(peak) && peak > -1) issues.push("Audio may be clipping.");
    if (silence.some(x=>x.kind==="start" && x.time>0.25)) issues.push("Noticeable silence at the beginning.");
    if (silence.some(x=>x.kind==="end" && duration-x.time>0.25)) issues.push("Noticeable silence at the end.");
    const rate = segment.text.length / Math.max(duration,0.01);
    if (rate > 25) issues.push("Text is unusually long for the clip duration.");
    if (rate < 1.5 && segment.text.length > 8) issues.push("Text may be too short for the clip duration.");
    res.json({ ok:true, duration:Number(duration.toFixed(3)), mean_volume:Number.isFinite(mean)?mean:null, peak_volume:Number.isFinite(peak)?peak:null, silence, status:issues.length?"warning":"good", issues });
  } catch(error) { res.status(500).json({error:error.message || "Quality check failed."}); }
});
app.get("/api/dashboard", async (_req,res) => {
  const items = await allManifests(), archive = await readVerified();
  let clips=0, pending=0, deleted=0, seconds=0, speakers=new Set();
  for (const item of items) {
    const data=item.data, segments=data.segments||[];
    speakers.add(data.speaker_id||"speaker_01");
    clips+=segments.length;
    pending+=segments.length;
    deleted+=(data.deletedSegments||[]).length;
  }
  for (const clip of archive.clips) { speakers.add(clip.speaker_id||"speaker_01"); seconds+=Math.max(0,Number(clip.end)-Number(clip.start)); }
  const verified=archive.clips.length;
  res.json({recordings:items.length,clips:clips+verified,verified,pending,deleted,speakers:speakers.size,verified_seconds:Number(seconds.toFixed(2)),verified_hours:Number((seconds/3600).toFixed(2))});
});
app.get("/api/validate", async (_req,res) => {
  try {
    const issues=[], seenText=new Map(), archive=await readVerified();let checked=0,totalSeconds=0;
    for(const clip of archive.clips){
      const stem=clip.stem,file=path.join(outputDir(stem),path.basename(clip.wav));
      const exists=await fs.stat(file).then(x=>x.isFile()).catch(()=>false);
      if(!exists){issues.push({stem,id:clip.id,level:"error",message:"Verified WAV file is missing."});continue;}
      checked++;
      if(!String(clip.text||"").trim()) issues.push({stem,id:clip.id,level:"error",message:"Transcript is empty."});
      if(!clip.speaker_id) issues.push({stem,id:clip.id,level:"warning",message:"Speaker ID is missing."});
      if(!clip.language||clip.language==="und") issues.push({stem,id:clip.id,level:"warning",message:"Language code is not assigned."});
      const normalized=String(clip.text||"").normalize("NFKC").toLocaleLowerCase().replace(/[\s\p{P}]+/gu," ").trim();
      if(normalized){if(seenText.has(normalized))issues.push({stem,id:clip.id,level:"warning",message:"Transcript duplicates "+seenText.get(normalized)+"."});else seenText.set(normalized,stem+" #"+clip.id);}
      try{
        const duration=await getDuration(file),expected=Number(clip.end)-Number(clip.start);
        totalSeconds+=duration;
        if(Math.abs(duration-expected)>0.15)issues.push({stem,id:clip.id,level:"error",message:"WAV duration does not match stored timestamps."});
        const probe=await run("ffprobe",["-v","error","-select_streams","a:0","-show_entries","stream=sample_rate,channels","-of","csv=p=0",file]);
        if(!/^24000,1$/.test(probe.trim()))issues.push({stem,id:clip.id,level:"error",message:"Expected 24000 Hz mono audio; found "+probe.trim()+"."});
      }catch(error){issues.push({stem,id:clip.id,level:"error",message:"Audio validation failed: "+error.message});}
    }
    res.json({ok:issues.every(x=>x.level!=="error"),verified:archive.clips.length,checked,issues,total_seconds:Number(totalSeconds.toFixed(2)),errors:issues.filter(x=>x.level==="error").length,warnings:issues.filter(x=>x.level==="warning").length});
  }catch(error){res.status(500).json({error:error.message||"Dataset validation failed."});}
});
app.get("/api/metadata.csv", async (_req, res) => {
  await buildMetadata();
  res.download(path.join(OUTPUT, "metadata.csv"));
});
app.get("/api/wifi", (_req, res) => res.json({ port: PORT, addresses: lanAddresses() }));

app.get("/api/update/status", (_req,res) => res.json(updateTask));
async function checkForUpdates() {
  if (updateRunning) return;
  updateRunning = true;
  updateTask = { ...updateTask, state:"checking", message:"Checking GitHub for updates…", error:null };
  try {
    if ((await run("git",["rev-parse","--is-inside-work-tree"])).trim() !== "true") throw new Error("This folder is not a Git repository.");
    const upstream = await run("git",["rev-parse","--abbrev-ref","--symbolic-full-name","@{u}"]);
    const split = upstream.split("/");
    if (split.length < 2) throw new Error("Could not identify the GitHub upstream branch.");
    const remote = split.shift(), remoteBranch = split.join("/");
    const dirty = await run("git",["status","--porcelain","--untracked-files=no"]);
    if (dirty) throw new Error("Tracked application files have local edits. Automatic update paused to protect them.");
    await run("git",["fetch",remote,remoteBranch]);
    const ahead = Number(await run("git",["rev-list","--count","HEAD.."+upstream]));
    if (!ahead) {
      updateTask = { state:"current", message:"AudioDS is up to date", checkedAt:new Date().toISOString(), updatedAt:updateTask.updatedAt, error:null };
      return;
    }
    if (autoTask.running || localCheckTask.running || youtubeSubtitleTask.running) {
      updateTask = { ...updateTask, state:"pending", message:"An AudioDS task is running. Update will wait until it finishes.", checkedAt:new Date().toISOString() };
      return;
    }
    const beforePackage = await fs.readFile(path.join(ROOT,"package.json"),"utf8").catch(()=>"");
    await run("git",["pull","--ff-only",remote,remoteBranch]);
    const afterPackage = await fs.readFile(path.join(ROOT,"package.json"),"utf8").catch(()=>"");
    if (beforePackage !== afterPackage) {
      updateTask = { ...updateTask, state:"installing", message:"Installing updated dependencies…" };
      await run("npm",["install","--no-save","--package-lock=false","--no-audit","--no-fund"]);
    }
    updateTask = { state:"restarting", message:"Update installed. Restarting AudioDS…", checkedAt:new Date().toISOString(), updatedAt:new Date().toISOString(), error:null };
    if (serverInstance) serverInstance.close(() => {
      try {
        const child = spawn(process.execPath,[path.join(ROOT,"server.js")],{cwd:ROOT,stdio:"inherit",env:{...process.env,AUDIODS_UPDATED_CHILD:"1"}});
        child.once("spawn",()=>process.exit(0));
        child.once("error",error=>{
          console.error("AudioDS restart failed:",error);
          serverInstance=app.listen(PORT,HOST);
          updateTask={...updateTask,state:"error",message:"Update installed, but restart failed.",error:error.message};
        });
      } catch(error) {
        console.error("AudioDS restart failed:",error);
        serverInstance=app.listen(PORT,HOST);
        updateTask={...updateTask,state:"error",message:"Update installed, but restart failed.",error:error.message};
      }
    });
  } catch(error) {
    updateTask = { ...updateTask, state:"error", message:"Automatic update paused", checkedAt:new Date().toISOString(), error:error.message || String(error) };
    console.error("AudioDS auto-update:",error.message || error);
  } finally { updateRunning = false; }
}


function lanAddresses() {
  const found = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === "IPv4" && !item.internal) found.push(item.address);
    }
  }
  return [...new Set(found)];
}


function youtubeUrl(value) {
  let parsed;
  try { parsed = new URL(String(value).trim()); } catch { throw new Error("Invalid YouTube URL: " + value); }
  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (!["youtube.com","m.youtube.com","music.youtube.com","youtu.be","youtube-nocookie.com"].includes(host)) {
    throw new Error("Only YouTube channel or video URLs are accepted: " + value);
  }
  const channelPath = /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/videos)?\/?$/.test(parsed.pathname);
  const videoPath = host === "youtu.be" ? !!parsed.pathname.slice(1) :
    !!parsed.searchParams.get("v") || /^\/(shorts|live|embed)\/[^/]+/.test(parsed.pathname);
  if (!channelPath && !videoPath) throw new Error("Use a YouTube channel /videos page or video URL.");
  return parsed.toString();
}
function runYtDlp(args) {
  return new Promise((resolve, reject) => {
    const child = spawn("yt-dlp", args, { stdio:["ignore","pipe","pipe"] });
    let stdout="",stderr="";
    child.stdout.on("data",d=>stdout+=d.toString());
    child.stderr.on("data",d=>stderr+=d.toString());
    child.on("error",error=>reject(new Error(error.code==="ENOENT"?"yt-dlp is not installed. In Termux run: pkg install yt-dlp":error.message)));
    child.on("close",code=>code===0?resolve(stdout.trim()):reject(new Error(stderr.trim().slice(-1800)||"yt-dlp exited with code "+code)));
  });
}
function listYoutubeChannel(url) {
  return new Promise((resolve,reject)=>{
    const child=spawn("yt-dlp",["--flat-playlist","--dump-json","--no-warnings",url],{stdio:["ignore","pipe","pipe"]});
    let buffer="",stderr="",entries=[],settled=false;
    const fail=error=>{if(!settled){settled=true;reject(error)}};
    child.stdout.on("data",chunk=>{
      buffer+=chunk.toString();
      const lines=buffer.split(/\r?\n/);
      buffer=lines.pop()||"";
      for(const line of lines){
        if(!line.trim())continue;
        try{
          const entry=JSON.parse(line);
          if(!entry.id)return;
          entries.push({url:"https://www.youtube.com/watch?v="+encodeURIComponent(entry.id),title:String(entry.title||"YouTube video"),id:String(entry.id)});
          youtubeSubtitleTask.current=entries.length+" videos found";
          youtubeSubtitleTask.message="Listing channel videos… "+entries.length+" found";
          youtubeSubtitleTask.percent=Math.min(10,Math.max(1,Math.floor(entries.length/10)));
          youtubeSubtitleTask.updated=Date.now();
        }catch(error){fail(new Error("Could not parse yt-dlp channel listing: "+error.message));child.kill();return}
      }
    });
    child.stderr.on("data",chunk=>{stderr=(stderr+chunk.toString()).slice(-3000)});
    child.on("error",error=>fail(new Error(error.code==="ENOENT"?"yt-dlp is not installed. In Termux run: pkg install yt-dlp":error.message)));
    child.on("close",code=>{
      if(settled)return;
      if(buffer.trim()){
        try{
          const entry=JSON.parse(buffer);
          if(entry.id)entries.push({url:"https://www.youtube.com/watch?v="+encodeURIComponent(entry.id),title:String(entry.title||"YouTube video"),id:String(entry.id)});
        }catch(error){fail(new Error("Could not parse yt-dlp channel listing: "+error.message));return}
      }
      if(code!==0){fail(new Error(stderr.trim().slice(-1800)||"yt-dlp exited with code "+code));return}
      settled=true;
      resolve(entries);
    });
  });
}
async function expandYoutubeInputs(inputs) {
  const videos=[];
  for(const url of inputs){
    const parsed=new URL(url);
    if(/^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/videos)?\/?$/.test(parsed.pathname)){
      youtubeSubtitleTask.phase="listing";
      youtubeSubtitleTask.current="Reading channel video list";
      youtubeSubtitleTask.message="Finding every video in the channel…";
      const entries=await listYoutubeChannel(url);
      videos.push(...entries);
    }else{
      videos.push({url,title:"",id:""});
    }
  }
  const unique=[...new Map(videos.map(item=>[item.id||item.url,item])).values()];
  if(!unique.length)throw new Error("No videos were found in the supplied channel or URL list.");
  if(unique.length>500)throw new Error("This request found "+unique.length+" videos. The safety limit is 500 videos per run.");
  return unique;
}
async function runYoutubeSubtitleTask(inputs) {
  youtubeSubtitleTask={running:true,phase:"listing",percent:0,message:"Preparing video list…",done:0,total:0,current:"",results:[],error:null,updated:Date.now()};
  try {
    const manualDir=path.join(YT_SUBTITLE_DIR,"manual");
    const automaticDir=path.join(YT_SUBTITLE_DIR,"automatic");
    await fs.mkdir(manualDir,{recursive:true});
    await fs.mkdir(automaticDir,{recursive:true});
    const videos=await expandYoutubeInputs(inputs);
    const previous=await readJson(path.join(YT_SUBTITLE_DIR,"index.json"),{videos:[]});
    const previousById=new Map((Array.isArray(previous.videos)?previous.videos:[]).filter(item=>item&&item.id).map(item=>[String(item.id),item]));
    const previousByUrl=new Map((Array.isArray(previous.videos)?previous.videos:[]).filter(item=>item&&item.url).map(item=>[String(item.url),item]));
    const [manualFiles,automaticFiles]=await Promise.all([fs.readdir(manualDir),fs.readdir(automaticDir)]);
    const hasLanguageFiles=(files,id,languages)=>languages.every(lang=>files.some(file=>file.startsWith(id+"."+lang+".")));
    const concurrency=Math.max(1,Math.min(6,Number(process.env.YTDLP_CONCURRENCY)||4));
    youtubeSubtitleTask.total=videos.length;
    youtubeSubtitleTask.phase="checking";
    youtubeSubtitleTask.message="Found "+videos.length+" video(s). Processing up to "+concurrency+" at once…";
    const results=new Array(videos.length);
    let next=0,active=0,done=0;
    const updateProgress=()=>{
      youtubeSubtitleTask.done=done;
      youtubeSubtitleTask.percent=Math.round(done/videos.length*100);
      youtubeSubtitleTask.current=active+" active · "+done+" / "+videos.length+" completed";
      youtubeSubtitleTask.message="Processed "+done+" / "+videos.length+" videos ("+active+" active)…";
      youtubeSubtitleTask.updated=Date.now();
    };
    async function processVideo(index){
      const video=videos[index],url=video.url;
      const old=previousById.get(String(video.id||""))||previousByUrl.get(String(video.url));
      try{
        youtubeSubtitleTask.phase="checking";
        const raw=await runYtDlp(["--no-playlist","--skip-download","--dump-single-json","--no-warnings",url]);
        const info=JSON.parse(raw);
        const duration=Number.isFinite(Number(info.duration))?Number(info.duration):null;
        const id=String(info.id||video.id||"");
        const title=String(info.title||video.title||"YouTube video");
        if(duration!==null&&duration>12*60){
          results[index]={id,title,url,duration,manual:[],automatic:[],manualDownloaded:false,automaticDownloaded:false,skipped:true,skipReason:"Longer than 12 minutes",error:null};
          done++;
          updateProgress();
          return;
        }
        if(old&&!old.error){
        const oldManual=Array.isArray(old.manual)?old.manual:[];
        const oldAuto=Array.isArray(old.automatic)?old.automatic:[];
        const manualReady=!oldManual.length||hasLanguageFiles(manualFiles,String(old.id),oldManual);
        const autoReady=!oldAuto.length||hasLanguageFiles(automaticFiles,String(old.id),oldAuto);
        if(manualReady&&autoReady&&(old.manualDownloaded||!oldManual.length)&&(old.automaticDownloaded||!oldAuto.length)){
          results[index]={...old,duration,skipped:true};
          done++;
          updateProgress();
          return;
        }
        }
        const manual=Object.keys(info.subtitles||{});
        const automatic=Object.keys(info.automatic_captions||{});
        const record={id,title,url,duration,manual,automatic,manualDownloaded:false,automaticDownloaded:false,error:null};
        if(manual.length){
          youtubeSubtitleTask.phase="downloading";
          await runYtDlp(["--no-playlist","--skip-download","--write-subs","--all-subs","--sub-format","vtt/best","--no-warnings","--ignore-errors","--no-overwrites","--output",path.join(manualDir,"%(id)s.%(language)s.%(ext)s"),url]);
          record.manualDownloaded=true;
        }
        if(automatic.length){
          youtubeSubtitleTask.phase="downloading";
          await runYtDlp(["--no-playlist","--skip-download","--write-auto-subs","--all-subs","--sub-format","vtt/best","--no-warnings","--ignore-errors","--no-overwrites","--output",path.join(automaticDir,"%(id)s.%(language)s.%(ext)s"),url]);
          record.automaticDownloaded=true;
        }
        if(!manual.length&&!automatic.length)record.error="No subtitles are available for this video.";
        results[index]=record;
      }catch(error){
        results[index]={id:String(video.id||""),url,title:video.title||"",duration:null,manual:[],automatic:[],manualDownloaded:false,automaticDownloaded:false,error:error.message};
      }
      done++;
      updateProgress();
    }
    async function worker(){
      while(true){
        const index=next++;
        if(index>=videos.length)return;
        active++;
        updateProgress();
        try{await processVideo(index);}finally{active--;updateProgress();}
      }
    }
    await Promise.all(Array.from({length:Math.min(concurrency,videos.length)},()=>worker()));
    youtubeSubtitleTask.results=results;
    const index={updated:new Date().toISOString(),channelInputs:inputs,videos:results};
    await writeJson(path.join(YT_SUBTITLE_DIR,"index.json"),index);
    youtubeSubtitleTask.phase="complete";
    youtubeSubtitleTask.message="Finished. Subtitles saved locally in data/youtube-subtitles.";
    youtubeSubtitleTask.percent=100;
    youtubeSubtitleTask.done=videos.length;
    youtubeSubtitleTask.current="";
  }catch(error){
    youtubeSubtitleTask.phase="error";youtubeSubtitleTask.error=error.message;youtubeSubtitleTask.message=error.message;
  }finally{
    youtubeSubtitleTask.running=false;youtubeSubtitleTask.updated=Date.now();
  }
}

app.get("/api/youtube-subtitles/status",(_req,res)=>res.json(youtubeSubtitleTask));
app.post("/api/youtube-subtitles/start",(req,res)=>{
  if(youtubeSubtitleTask.running)return res.status(409).json({error:"A YouTube subtitle download is already running."});
  const raw=String(req.body?.urls||"");
  const values=Array.isArray(req.body?.urls)?req.body.urls:raw.split(/\r?\n/);
  const urls=[...new Set(values.map(value=>String(value).trim()).filter(Boolean))];
  if(!urls.length)urls.push("https://www.youtube.com/@haithamtalaatenglish9895/videos");
  if(!urls.length)return res.status(400).json({error:"Paste at least one YouTube channel or video URL."});
  if(urls.length>20)return res.status(400).json({error:"You can submit up to 20 channel/video URLs at a time."});
  let valid;
  try{valid=urls.map(youtubeUrl);}catch(error){return res.status(400).json({error:error.message});}
  runYoutubeSubtitleTask(valid);
  res.json({ok:true,started:true,total:valid.length});
});

app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: error.message || "Server error" });
});

async function main() {
  await fs.mkdir(INPUT, { recursive: true });
  await fs.mkdir(OUTPUT, { recursive: true });
  await fs.mkdir(YT_SUBTITLE_DIR, { recursive: true });
  await migrateLegacyVerified();
  try {
    await run("ffmpeg", ["-version"]);
    await run("ffprobe", ["-version"]);
  } catch {
    console.error("FFmpeg is required. Install it with: pkg install ffmpeg");
    process.exit(1);
  }
  serverInstance = app.listen(PORT, HOST, () => {
    console.log("\nAudioDS is running.");
    console.log("On this phone: http://127.0.0.1:" + PORT);
    for (const address of lanAddresses()) console.log("On same Wi-Fi: http://" + address + ":" + PORT);
    console.log("\nInput:  " + INPUT);
    console.log("Automatic GitHub updates: enabled (checks every 30 seconds).");
    setTimeout(requestLocalAutoCheck, 8000);
    setTimeout(checkForUpdates, 45000);
    setInterval(checkForUpdates, 30 * 1000);

    console.log("Output: " + OUTPUT);
    console.log("Keep Termux open while using the website. Press Ctrl+C to stop.\n");
  });
}
main();
