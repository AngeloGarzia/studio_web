import "dotenv/config";
import { startIcalSync } from "./modules/ical/ical.service.js";
import { createServer } from "node:http";
import { Server } from "socket.io";
import { getEnv } from "./config/env.js";
import { getAppOrigins } from "./config/appOrigin.js";
import { createApp } from "./app.js";
import { createCompositionRoot } from "./compositionRoot.js";
import { ensureAdmin } from "./bootstrap/ensureAdmin.js";
import { startAccessLogPurge } from "./modules/accessLog/accessLogRetention.js";
import { enforceVerifiedOwners, startComplianceJobs } from "./modules/compliance/complianceJobs.js";
import { MailService } from "./modules/mail/mail.service.js";
import { PrismaSettingsRepository } from "./modules/settings/settings.repository.js";
import { createMailSender } from "./infra/mail.js";

const env = getEnv();

const httpServer = createServer();
const io = new Server(httpServer, {
  cors: {
    origin: getAppOrigins(),
    credentials: true
  }
});
const { routers, prisma } = createCompositionRoot(io);
const app = createApp(routers);
httpServer.on("request", app);

await ensureAdmin(prisma);
startAccessLogPurge(env.ACCESS_LOG_RETENTION_DAYS);
const jobsMail = new MailService(createMailSender(), new PrismaSettingsRepository(prisma));
// Aucun bien sans propriétaire vérifié n’est servi, même juste après le démarrage.
await enforceVerifiedOwners(jobsMail);
startComplianceJobs(jobsMail);
startIcalSync(jobsMail);
httpServer.listen(env.PORT, () => {
  console.log(`API running on http://localhost:${env.PORT}`);
});
