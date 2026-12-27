import { describe, expect, it } from "vitest";
import { prisma } from "../src/infra/db.js";
import {
  createAdmin,
  createClient,
  createGuest,
  createOwnerA,
  createOwnerB
} from "./factories.js";
import { loginCookieClient } from "./http.js";

describe("factories", () => {
  it("crée ADMIN, OWNER A + logement A, OWNER B + logement B, CLIENT et guest", async () => {
    const admin = await createAdmin();
    const ownerA = await createOwnerA();
    const ownerB = await createOwnerB();
    const client = await createClient();
    const guest = await createGuest();

    expect(admin.role).toBe("ADMIN");
    expect(ownerA.owner.role).toBe("OWNER");
    expect(ownerA.lodging.name).toBe("Logement A");
    expect(ownerB.owner.role).toBe("OWNER");
    expect(ownerB.lodging.name).toBe("Logement B");
    expect(client.role).toBe("CLIENT");
    expect(guest.email).toBe("guest@test.local");

    const guestRow = await prisma.user.findUniqueOrThrow({ where: { id: guest.id } });
    expect(guestRow.isGuest).toBe(true);

    const agent = await loginCookieClient(ownerA.owner);
    const me = await agent.get("/api/me");
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ email: ownerA.owner.email, role: "OWNER" });
  });
});
