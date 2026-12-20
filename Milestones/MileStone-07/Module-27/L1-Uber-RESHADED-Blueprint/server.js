import express from "express";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { INPUT_BOUNDS, DISPATCH_FLOWS, PRESETS, evaluateBotec } from "./capacityEngine.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_STATIC_DIR = path.join(__dirname, "static");

/**
 * Builds the Express application cleanly so tests run against ephemeral ports
 * and Stage B Part 3 UI mounts automatically once static/index.html is added.
 */
export function createApp({ staticDir = DEFAULT_STATIC_DIR, port = Number(process.env.PORT || 3001) } = {}) {
  const app = express();
  app.set("query parser", "simple");
  app.use(express.json({ limit: "32kb" }));

  const indexHtmlPath = path.join(staticDir, "index.html");
  const hasStaticUi = () => {
    const file = fs.statSync(indexHtmlPath, { throwIfNoEntry: false });
    return Boolean(file?.isFile() && file.size);
  };

  if (fs.existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: false, redirect: false }));
  }

  app.get("/", (_req, res) => {
    if (hasStaticUi()) return res.sendFile(indexHtmlPath);
    return res.status(200).json({
      service: "uber-reshaded-explorer",
      status: "ok",
      uiMounted: false,
      message: "Capacity estimates and dispatch examples are available through the API.",
      endpoints: [
        "GET /health",
        "GET /api/presets",
        "GET /api/botec/evaluate",
        "POST /api/botec/evaluate"
      ]
    });
  });

  app.get("/health", (_req, res) => {
    res.status(200).json({
      status: "ok",
      service: "uber-reshaded-explorer",
      port,
      uiAvailable: hasStaticUi()
    });
  });

  app.get("/api/presets", (_req, res) => {
    const baselineEvaluation = evaluateBotec();
    res.status(200).json({
      bounds: INPUT_BOUNDS,
      presets: Object.values(PRESETS),
      flows: Object.values(DISPATCH_FLOWS),
      baselineEvaluation
    });
  });

  const handleEvaluate = (rawParams, res) => {
    try {
      const result = evaluateBotec(rawParams);
      return res.status(200).json(result);
    } catch (err) {
      if (err instanceof RangeError) {
        return res.status(400).json({ error: err.message });
      }
      return res.status(500).json({ error: "Unexpected error evaluating capacity model" });
    }
  };

  app.get("/api/botec/evaluate", (req, res) => handleEvaluate(req.query, res));
  app.post("/api/botec/evaluate", (req, res) => {
    if (!req.is("application/json")) return res.status(415).json({ error: "Expected application/json" });
    if (!req.get("transfer-encoding") && !Number(req.get("content-length"))) {
      return res.status(400).json({ error: "Expected a JSON object" });
    }
    return handleEvaluate(req.body, res);
  });

  app.use((err, _req, res, next) => {
    if (err.status === 400 || err.status === 413) {
      return res.status(err.status).json({ error: err.status === 413 ? "Request too large" : "Invalid JSON" });
    }
    next(err);
  });

  return app;
}

const isMainEntry = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isMainEntry) {
  const port = Number(process.env.PORT || 3001);
  const app = createApp({ port });
  const server = app.listen(port, () => {
    console.log(`uber-reshaded-explorer listening on http://127.0.0.1:${port}`);
  });

  const shutdown = (signal) => {
    console.log(`\nReceived ${signal}, shutting down HTTP server...`);
    server.close(() => {
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}
