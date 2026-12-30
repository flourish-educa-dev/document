#!/usr/bin/env bun
import "dotenv/config";
import { getDocumentConfig } from "./config";
import { documentDb } from "./databases/db";
import {
  drainQueue,
  recoverStaleLocks,
} from "./services/worker";

const cfg = getDocumentConfig();
let running = true;

console.info(
  `[DocumentWorkerCLI] Starting standalone worker (concurrency=${cfg.workerConcurrency}, poll=${cfg.workerPollIntervalMs}ms, ai=${cfg.aiProvider}/${cfg.llmModel}, embed=${cfg.embeddingModel})`
);

async function loop() {
  while (running) {
    try {
      const recovered = await recoverStaleLocks();
      if (recovered > 0) {
        console.warn(`[DocumentWorkerCLI] Recovered ${recovered} stale locked jobs`);
      }
      await drainQueue();
    } catch (err) {
      console.error("[DocumentWorkerCLI] Poll error:", err);
    }
    await new Promise((resolve) => setTimeout(resolve, cfg.workerPollIntervalMs));
  }
}

const shutdown = async (signal: string) => {
  console.info(`[DocumentWorkerCLI] Received ${signal}, shutting down...`);
  running = false;
  await documentDb.destroy().catch(() => {});
  process.exit(0);
};

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

void loop();
