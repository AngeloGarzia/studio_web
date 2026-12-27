import { prisma } from "../../infra/db.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export async function purgeExpiredAccessLogs(input: { retentionDays: number; now?: Date }): Promise<number> {
  const now = input.now ?? new Date();
  const cutoff = new Date(now.getTime() - input.retentionDays * DAY_MS);
  const result = await prisma.accessLog.deleteMany({
    where: { createdAt: { lt: cutoff } }
  });
  return result.count;
}

export function startAccessLogPurge(retentionDays: number): void {
  const run = () => {
    void purgeExpiredAccessLogs({ retentionDays }).catch((error: unknown) => {
      const detail = error instanceof Error ? error.message : "purge impossible";
      console.error("[access-log]", detail);
    });
  };
  run();
  setInterval(run, DAY_MS).unref();
}
