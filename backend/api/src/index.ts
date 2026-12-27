import "dotenv/config";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { getEnv } from "./config/env.js";
import { getAppOrigins } from "./config/appOrigin.js";
import { createApp } from "./app.js";
import { createCompositionRoot } from "./compositionRoot.js";
import { wireSocketJoin } from "./infra/socket.js";
import { ensureAdmin } from "./bootstrap/ensureAdmin.js";
import { startAccessLogPurge } from "./modules/accessLog/accessLogRetention.js";

const env = getEnv();

const httpServer = createServer();
const io = new Server(httpServer, {
  cors: {
    origin: getAppOrigins(),
    credentials: true
  }
});
wireSocketJoin(io);

const { routers, prisma } = createCompositionRoot(io);
const app = createApp(routers);
httpServer.on("request", app);

await ensureAdmin(prisma);
startAccessLogPurge(env.ACCESS_LOG_RETENTION_DAYS);
httpServer.listen(env.PORT, () => {
  console.log(`API running on http://localhost:${env.PORT}`);
});
