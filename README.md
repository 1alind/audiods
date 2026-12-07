# AudioDS

A local MP3 + SRT dataset preparation studio for Android/Termux. The phone runs the processing engine and serves a browser UI to devices on the same Wi-Fi network.

## Install on Termux

    pkg update && pkg upgrade
    pkg install nodejs ffmpeg git
    termux-setup-storage
    git clone https://github.com/1alind/audiods.git
    cd audiods
    npm install
    mkdir -p ~/storage/shared/AudioDS/input

Copy matching MP3 and SRT files into:

    ~/storage/shared/AudioDS/input

Example:

    sample.mp3
    sample.srt

The basenames must match.

## Start the Wi-Fi website

    npm start

AudioDS prints a local address such as:

    http://192.168.1.25:8787

Open that address on your phone, tablet, or another device connected to the same Wi-Fi network. Keep Termux running while using it. Use the address printed by your own phone, not the example above.

To use a different port:

    PORT=9000 npm start

To restrict access to the phone itself instead of the LAN:

    HOST=127.0.0.1 npm start

## Download source files from Hugging Face

The website includes a **Download to device** button connected to the public dataset folder:

    https://huggingface.co/datasets/nobies/myaudio/tree/main/original_audio

AudioDS lists the folder contents and downloads matching MP3 and SRT files directly into `data/input` on the phone. Files with the same name and size are skipped. Downloaded files then appear in the normal processing queue. No Hugging Face token is required for this public dataset.

## What it does

- Upload MP3 and SRT files through the website.
- Match files by basename.
- Cut each subtitle cue into a separate WAV with FFmpeg.
- Convert to 24 kHz mono PCM16 WAV.
- Preview clips in the browser.
- Mark clips verified or pending.
- Download metadata.csv containing verified clips only.

Uploaded source files and generated data are stored locally in the repository's data folder. They are not uploaded to a cloud service.

## Notes

- This is a local-network tool, not a public website.
- Use it only on a trusted Wi-Fi network. Anyone who can reach the open port can use the local interface.
- Do not expose this port to the public internet.
- Android may pause background processes; keep Termux active during long processing jobs.
- FFmpeg is required. Node dependencies are installed by npm.
