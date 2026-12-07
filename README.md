# AudioDS

AudioDS is a local TTS dataset preparation studio for Termux/Android. It downloads paired MP3/SRT source files, creates aligned WAV clips, provides a browser-based review workflow, and exports verified training metadata.

## Install

```bash
pkg update && pkg upgrade
pkg install nodejs ffmpeg git yt-dlp
git clone https://github.com/1alind/audiods.git
cd audiods
npm install
npm start
```

Open the same-Wi-Fi address printed by Termux, usually `http://PHONE-IP:8787`.

## Source workflow

Press **Download & process all**. AudioDS automatically:

1. Lists MP3 and SRT files in `nobies/myaudio/original_audio`.
2. Downloads missing or changed files into `data/input`.
3. Matches MP3/SRT pairs by filename.
4. Cuts each valid subtitle cue into an individual WAV.
5. Converts audio to 24 kHz, mono, PCM signed 16-bit.
6. Reuses unchanged files and displays processing progress.

## YouTube subtitles

Use the **YouTube subtitles** panel. The channel `https://www.youtube.com/@haithamtalaatenglish9895/videos` is pre-filled and is used automatically if the URL field is empty. Replace it to process another channel or individual video URLs (up to 20 submitted URLs). Channel runs support up to 500 videos. AudioDS checks each video's metadata first and downloads tracks only when its duration is 12 minutes or less; videos longer than 12 minutes are skipped without downloading subtitles. It downloads every available manual and auto-generated subtitle track as VTT. It processes up to 4 videos in parallel by default (set `YTDLP_CONCURRENCY=1` to `6` to change this), skips videos whose previously downloaded tracks are still present, and uses `--no-overwrites` to preserve existing subtitle files. Tracks are kept separately in `data/youtube-subtitles/manual` and `data/youtube-subtitles/automatic`, with an `index.json` describing the source video and available languages. It does not download video/audio or upload subtitle files.

Install the downloader in Termux if needed:

```bash
pkg install yt-dlp
```

## Match YouTube subtitles to source recordings

After downloading YouTube VTT tracks, use **Match subtitles to recordings** in the YouTube subtitles panel. AudioDS compares each local MP3/SRT pair against downloaded manual and automatic VTT transcripts, ranks the closest video/track by word overlap, and displays the best match with a link to the video. This is a read-only comparison: it does not modify source SRTs, WAV clips, or verified metadata. Weak matches should be checked manually.

## TTS review

For each recording:

- Listen to each clip and inspect its waveform.
- Edit timestamps and transcript text, then regenerate the WAV.
- Run an audio quality check for duration, low volume, possible clipping, and leading/trailing silence.
- Mark clips verified or return them to pending review.
- Delete an unwanted clip without touching the original MP3/SRT.
- Restore recently deleted clips from the recording's deleted-clips list.
- Set a speaker ID and language code (for example `speaker_01` and `kmr`, `ar`, or `en`).
- Inspect a generated waveform for every clip.
- Run the dataset validator before exporting. It checks WAV presence, duration/timestamp agreement, 24 kHz mono format, empty transcripts, unassigned language, and duplicate text.

Quality checks are advisory. They do not automatically reject or delete clips. Always listen to the audio before accepting a transcript.

## Dataset dashboard and export

The dashboard summarizes verified clips, verified audio hours, pending clips, and speaker count.

Download `/api/metadata.csv` to export verified clips only. Metadata columns:

- `file_name`
- `text`
- `speaker_id`
- `language`
- `source_file`
- `start`, `end`, `duration`
- `sample_rate`, `channels`

## Hugging Face upload

Create a Hugging Face **write** access token and start AudioDS with:

```bash
HF_TOKEN=hf_your_write_token npm start
```

Use the **Upload verified clips** button to upload verified WAVs and metadata to `nobies/myaudio/verified_clips/`. The source folder `original_audio/` is left untouched. Keep the token private; never put it in source files or commit it to GitHub.

## Storage

- Source MP3/SRT: `data/input`
- WAV clips and manifests: `data/output/RECORDING_NAME/`
- Dataset metadata: `data/output/metadata.csv`
- Hugging Face upload metadata: `data/output/hf-metadata.csv`

## Important notes

- Keep Termux running during long downloads and processing.
- The server listens on the local network. Use a trusted Wi-Fi network and do not expose port 8787 to the public internet.
- AudioDS currently creates single-speaker-labelled clips; speaker labels must be assigned accurately by the dataset creator.
- Quality heuristics are not a substitute for human listening or transcript proofreading.
- Before training, review train/validation/test splitting at the speaker/source level to avoid data leakage.
