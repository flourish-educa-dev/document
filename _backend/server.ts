import { Elysia } from "elysia";
import {
  registerHandleError,
  registerOverrideHttpMethod,
} from "@/externals/utils/elysia";
import DocumentController from "./controllers/DocumentController";
import FolderController from "./controllers/FolderController";
import HealthController from "./controllers/HealthController";
import SearchChatController from "./controllers/SearchChatController";
import { ensureWorkerLoopStarted } from "./services/worker";

/**
 * Instance server Elysia untuk sub-aplikasi Document Management (E-Dokumen)
 */
const server = new Elysia({ prefix: "/document/api" });

registerHandleError(server);
registerOverrideHttpMethod(server);

server.use(HealthController);
server.use(FolderController);
server.use(DocumentController);
server.use(SearchChatController);

// Mulai background worker polling loop untuk PostgreSQL job queue (kecuali dinonaktifkan)
if (process.env.DOCUMENT_DISABLE_EMBEDDED_WORKER !== "true") {
  ensureWorkerLoopStarted();
}

export default server;
