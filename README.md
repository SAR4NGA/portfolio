# Pasindu Saranga — Portfolio

Personal portfolio built with React 19 + TypeScript + Vite + Tailwind CSS.

## Getting started

```bash
npm install
npm run dev      # http://localhost:3000
npm run build    # production build -> dist/
```

## Project chatbot (AI proxy)

The chatbot calls a small Cloudflare Worker proxy so API keys are not shipped to the browser.

1. Create local Worker secrets (do not commit):
   ```bash
   cp worker/.dev.vars.example worker/.dev.vars
   # then set GEMINI_API_KEY and OPENROUTER_API_KEY in worker/.dev.vars
   ```
2. Set the public frontend URL:
   ```bash
   # .env
   VITE_CHAT_API_URL=http://localhost:8787
   ```
3. Run the Worker and the site:
   ```bash
   npm run worker:dev
   npm run dev
   ```

### Production

- Set Worker secrets (keeps keys server-side):
  ```bash
  npx wrangler secret put GEMINI_API_KEY --config worker/wrangler.toml
  npx wrangler secret put OPENROUTER_API_KEY --config worker/wrangler.toml
  ```
- Deploy the Worker:
  ```bash
  npm run worker:deploy
  ```
- In GitHub repo settings, add Actions variable `VITE_CHAT_API_URL` with the Worker URL.
- GitHub Pages deploy uses that public URL only; no AI API keys are injected into the frontend build.

## Tech stack

- React 19, TypeScript, Vite 8
- Tailwind CSS v4, Framer Motion
- React Router v7, react-helmet-async
- Cloudflare Worker proxy for chatbot provider calls
