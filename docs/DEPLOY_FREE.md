# Free deployment (Render) - about 10 minutes

Everything here is free: GitHub, Render's free web service, and a free Groq API key.

## 1. Get a free model key
1. Create an account at https://console.groq.com and create an API key.
2. Keep it handy as `LLM_API_KEY`. (Any OpenAI-compatible provider works; set `LLM_BASE_URL` and `LLM_MODEL` to match.)

## 2. Push to a public GitHub repo
Commit as you build, with small meaningful commits; judges read the history.
```bash
git init
git add .
git commit -m "Invoice Pilot: agent, tools, approval gate"
git branch -M main
git remote add origin https://github.com/<you>/invoice-pilot.git
git push -u origin main
```
Tip: run `npm install` once locally first and commit the generated `package-lock.json` so builds are reproducible.

## 3. Create the Render service
1. https://dashboard.render.com > **New** > **Blueprint** > connect the repo. Render reads `render.yaml` (plan: **free**).
2. When asked, paste `LLM_API_KEY`.
3. Wait for the build (first build takes several minutes). Your URL looks like `https://invoicepilot.onrender.com`.

## 4. Check it
- Open `/api/health` - should return `{"ok":true}`.
- Open the app, **Load sample data**, **Chase overdue invoices**. You should see a plan, tool steps (including `convert_currency` for the USD row), drafts, and an Approve button.
- Run `BASE_URL=https://<your-url> npm run eval` from your laptop and paste the score into the README.

## 5. Before judging (important)
The free service **sleeps after 15 minutes without traffic** and takes about a minute to wake up. Judges may open your link cold.
- Open the app yourself 2 minutes before you submit, and again whenever you share it.
- Optional: add a free uptime monitor (for example UptimeRobot) that requests `https://<your-url>/api/health` every 5 minutes so it stays awake.
- Free services also restart occasionally; the SQLite file lives in `/tmp` and resets. That is expected and harmless for this demo: each visitor gets a fresh isolated workspace.
- The free tier of the model provider has rate limits. The app retries and falls back to a second model, and limits runs per IP.

## If the build fails
- Read the Render build log. Most failures are a missing `LLM_API_KEY` (runtime, not build) or a typo in the repo path.
- Make sure the repo is public and `render.yaml` is at the repo root.
