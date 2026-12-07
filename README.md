# AudioDS

AudioDS is a local Termux app that downloads the public source dataset to your Android phone, automatically creates WAV clips from matching subtitles, and lets you review the results in a browser over Wi-Fi.

## Install

```bash
pkg update && pkg upgrade
pkg install nodejs ffmpeg git
git clone https://github.com/1alind/audiods.git
cd audiods
npm install
```

## Run

```bash
npm start
```

Open the same-Wi-Fi address printed by Termux, usually `http://PHONE-IP:8787`.

## One-button workflow

Press **Download & process all** in the website. AudioDS automatically:

1. Lists MP3 and SRT files in the public Hugging Face folder:
   https://huggingface.co/datasets/nobies/myaudio/tree/main/original_audio
2. Downloads missing or changed files directly into this phone's `data/input` folder. Files with matching sizes are skipped.
3. Matches each MP3 with its SRT by filename.
4. Creates one WAV per valid subtitle cue using FFmpeg.
5. Converts audio to 24 kHz, mono, PCM signed 16-bit.
6. Shows a live progress bar for downloading and WAV processing.
7. Makes the clips available for listening and manual verification.

No Hugging Face token is needed for this public dataset. Source files and generated clips stay on this device.

## Review and export

- Open **Review clips** for a recording.
- Listen to each WAV and mark it verified.
- Download `metadata.csv`. It contains verified clips only.

## Storage

- Source MP3/SRT: `data/input`
- WAV clips and manifests: `data/output/RECORDING_NAME/`
- Metadata: `data/output/metadata.csv`

## Notes

- Keep Termux running and prevent Android from sleeping it during long runs.
- Use only on a trusted Wi-Fi network. The local server listens on the LAN; do not expose port 8787 to the public internet.
- If a download or processing step fails, the progress panel shows the error. Press **Run again** to retry; already downloaded files and unchanged WAV clips are reused.
