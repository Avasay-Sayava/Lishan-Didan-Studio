# Naghada Lishan Didan Studio

Local-first lexicography, audio transcription, staging, and XeLaTeX dictionary studio for Jewish Neo-Aramaic (**Lishan Didan — Naghada / Naqadeh / Solduz**).

## Run Locally (Fedora Linux / macOS / Windows)

```bash
git clone https://github.com/Avasay-Sayava/Lishan-Didan-Studio.git
cd Lishan-Didan-Studio
cp .env.example .env
npm install
npm run dev
```

Open `http://localhost:3000`.

- **Private Data**: Lives in your browser's `IndexedDB` and optionally syncs to your own **Google Drive** (`Naghada Lishan Didan Vault/`). Zero personal records are stored in this repository.
- **Local-Only AI Keys**: Add `GEMINI_API_KEY` (and optional `GROQ_API_KEY`, etc.) to `.env`. `.env` is gitignored and AI routes are strictly disabled outside local loopback.
- **Migrate from Old Tool**: Open **Sync → Migrate & Import** and drop your folder or files (`words.yaml`, `roots.yaml`, `transcripts.json`, `staging.json`, `dismissed.json`, WhatsApp folder `.txt` + `.opus` voice notes, and audio folders).
- **XeLaTeX Dictionary Book**: Export a complete `.tex` book from **Sync → Exports** and compile locally with `xelatex lishan_didan_dictionary.tex` (run twice for index/links).

## Optional Phone PWA (Static GitHub Pages, Zero Backend)

If you also want to browse, edit, and record Ask Grandma clips on your phone via Google Drive (with zero server and zero API keys online), deploy `dist/` to GitHub Pages (`npm run build`) and add your `*.github.io` hostname in Firebase Console → Authentication → Authorized domains.
