import { Server } from "socket.io";
import { createApp } from "../src/app.js";
import { createCompositionRoot } from "../src/compositionRoot.js";

export function createTestApp() {
  const io = new Server({
    cors: { origin: "http://localhost:5173", credentials: true }
  });
  const { routers } = createCompositionRoot(io);
  return createApp(routers);
}
