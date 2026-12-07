#!/usr/bin/env node
// Local server without a Vercel account: serves public/ and runs api/*.js with the same req/res helpers Vercel gives.
// npm run dev  (reads .env)  ->  http://localhost:3000
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const pub = join(root, "public");
const port = Number(process.env.PORT || 3000);
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".ico": "image/x-icon" };

createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname.startsWith("/api/")) {
    const name = url.pathname.slice(5).replace(/[^a-z]/g, "");
    let mod;
    try {
      mod = await import(pathToFileURL(join(root, "api", `${name}.js`)).href);
    } catch {
      res.writeHead(404).end("not found");
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    req.query = Object.fromEntries(url.searchParams);
    req.body = body && /json/.test(req.headers["content-type"] || "") ? JSON.parse(body) : body;
    res.status = (c) => ((res.statusCode = c), res);
    res.json = (o) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(o));
      return res;
    };
    await mod.default(req, res);
    return;
  }
  let p = normalize(join(pub, decodeURIComponent(url.pathname)));
  if (!p.startsWith(pub)) return res.writeHead(403).end();
  try {
    if ((await stat(p)).isDirectory()) p = join(p, "index.html");
  } catch {
    if (!extname(p)) p += ".html";
  }
  try {
    const data = await readFile(p);
    res.writeHead(200, { "content-type": types[extname(p)] || "application/octet-stream" }).end(data);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(port, () => console.log(`Gainsheet on http://localhost:${port}`));
