# Naghada Lishan Didan Studio

A cross-OS lexicography, audio transcription, and field-elicitation studio for Jewish Neo-Aramaic (**Lishan Didan — Naghada / Naqadeh / Solduz**).

## Three-Pillar Architecture

| Pillar | Where it lives | Privacy & ownership |
| :--- | :--- | :--- |
| **1. Data** | Your browser (`IndexedDB`) + your private **Google Drive** (`Naghada Lishan Didan Vault/`) | Private to each user. Uses least-privilege `drive.file` access and always asks for confirmation before uploading. Zero user data is bundled in this repository or stored on the server. |
| **2. API Keys** | Strictly local (`.env` on your computer) or private host Environment Variables (**Render** / **Vercel**) | Never committed to GitHub, never saved to Google Drive, never entered in browser UI. |
| **3. Studio Code** | This public **GitHub** repository | Edit anywhere (Fedora Linux, VS Code, GitHub web, AI Studio). Push to `main` to auto-deploy updates to every device. |

---

## 1. Run Locally on Fedora Linux (or macOS / Windows)

```bash
git clone https://github.com/<your-username>/Lishan-Didan-Studio.git
cd Lishan-Didan-Studio
cp .env.example .env
```

Open `.env` in your editor and add your local keys (for example `GEMINI_API_KEY` and optional `GROQ_API_KEY`). `.env` is gitignored and never leaves your machine.

```bash
npm install
npm run dev
```

Open `http://localhost:3000`. Sign in with Google Drive to pull your private `Naghada Lishan Didan Vault/` (including `workbench/` staged edits and audio clips).

---

## 2. Auto-Deploy from GitHub (Phone & Any Computer)

### Option A: Render (Recommended — full 45 MB audio uploads)
1. Push this repository to GitHub.
2. On [Render](https://render.com), choose **New → Blueprint** and connect your GitHub repository (`render.yaml` is already configured).
3. Add your AI API keys (`GEMINI_API_KEY`, optional `GROQ_API_KEY`, etc.) in Render's private **Environment Variables** panel.
4. Every push to `main` automatically rebuilds and updates the live app.

### Option B: Vercel (Fast static SPA + serverless `/api/*`)
1. On [Vercel](https://vercel.com), import your GitHub repository (`vercel.json` and `api/index.ts` are already configured).
2. Add your AI API keys in Vercel's **Settings → Environment Variables**.
3. Note: Vercel serverless functions cap request bodies around ~4.5 MB, which works well for short Ask Grandma clips; use Render if you upload long multi-megabyte recordings for AI transcription.

### One-Time Step for Google Drive Sign-In on Your Live URL
In the **Firebase Console → Authentication → Settings → Authorized domains**, click **Add domain** and add your live hostname (for example `lishan-didan-studio.onrender.com` or `your-app.vercel.app`). `localhost` is already authorized by default.

---

## 3. Install as an App on Every OS (PWA + Offline Mode)

Once open in your browser, you can install **Naghada LD** as a standalone desktop or mobile app with offline `IndexedDB` editing:

- **Fedora Linux / Windows / macOS**: Open in **Chrome, Chromium, Brave, or Edge** and click the **Install** button in the top bar (or the address bar install icon). On Fedora with Firefox, bookmark or use the browser normally—all offline editing and Google Drive sync still work identically.
- **Android**: Open in Chrome and tap **Install** in the top bar (or menu → *Install app*).
- **iPhone / iPad (iOS)**: Open in Safari, tap **Install** in the top bar for the quick prompt, or tap **Share → Add to Home Screen**.

When you push updates to GitHub, the service worker refreshes automatically on next load—your local edits and Google Drive Vault stay untouched.
