import bcrypt from "bcryptjs";
import { prisma } from "../src/infra/db.js";
import { slugifyEstablishmentName } from "../src/shared/establishmentSlug.js";

function testSlug(name: string): string {
  return `${slugifyEstablishmentName(name)}-${Math.random().toString(36).slice(2, 10)}`;
}

export const TEST_PASSWORD = "TestPass123!";

export type TestUser = {
  id: string;
  email: string;
  password: string;
  role: "ADMIN" | "MANAGER" | "OWNER" | "CLIENT";
};

export type TestEstablishment = {
  id: string;
  name: string;
};

export type OwnerWithLodging = {
  owner: TestUser;
  lodging: TestEstablishment;
  ownerProfileId: string;
};

async function hash(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

async function createUser(input: {
  email: string;
  role: "ADMIN" | "MANAGER" | "OWNER" | "CLIENT";
  isGuest?: boolean;
  profileName: string;
}): Promise<TestUser> {
  const password = TEST_PASSWORD;
  const user = await prisma.user.create({
    data: {
      email: input.email,
      passwordHash: await hash(password),
      role: input.role,
      isGuest: input.isGuest ?? false,
      profileName: input.profileName
    }
  });
  return { id: user.id, email: user.email, password, role: input.role };
}

export async function createAdmin(email = "admin@test.local"): Promise<TestUser> {
  return createUser({ email, role: "ADMIN", profileName: "Admin Test" });
}

export async function createClient(email = "client@test.local"): Promise<TestUser> {
  return createUser({ email, role: "CLIENT", profileName: "Client Test" });
}

export async function createGuest(email = "guest@test.local"): Promise<TestUser> {
  return createUser({ email, role: "CLIENT", isGuest: true, profileName: "Guest Test" });
}

export async function createOwnerWithLodging(input: {
  email: string;
  lodgingName: string;
  isDefault?: boolean;
  isVisible?: boolean;
}): Promise<OwnerWithLodging> {
  const owner = await createUser({
    email: input.email,
    role: "OWNER",
    profileName: input.lodgingName
  });
  const lodging = await prisma.establishment.create({
    data: {
      name: input.lodgingName,
      slug: testSlug(input.lodgingName),
      isDefault: input.isDefault ?? false,
      isVisible: input.isVisible ?? true,
      publicationStatus: (input.isVisible ?? true) ? "PUBLISHED" : "HIDDEN",
      calendarUpdatedAt: new Date(),
      settings: { create: { studioName: input.lodgingName, city: "Balaruc-les-Bains", equipments: [] } }
    }
  });
  const ownerProfile = await prisma.owner.create({
    data: {
      userId: owner.id,
      firstName: "Owner",
      lastName: input.lodgingName,
      email: owner.email
    }
  });
  await prisma.establishmentOwner.create({
    data: { ownerId: ownerProfile.id, establishmentId: lodging.id }
  });
  await prisma.establishmentMember.create({
    data: { userId: owner.id, establishmentId: lodging.id }
  });
  await prisma.user.update({
    where: { id: owner.id },
    data: { activeEstablishmentId: lodging.id }
  });
  return {
    owner,
    lodging: { id: lodging.id, name: lodging.name },
    ownerProfileId: ownerProfile.id
  };
}

export async function createManagerWithLodgings(input: {
  email: string;
  lodgingIds: string[];
}): Promise<TestUser> {
  const manager = await createUser({
    email: input.email,
    role: "MANAGER",
    profileName: "Gestionnaire Test"
  });
  for (const establishmentId of input.lodgingIds) {
    await prisma.establishmentMember.create({
      data: { userId: manager.id, establishmentId }
    });
  }
  if (input.lodgingIds[0]) {
    await prisma.user.update({
      where: { id: manager.id },
      data: { activeEstablishmentId: input.lodgingIds[0] }
    });
  }
  return manager;
}

export async function createOwnerA() {
  return createOwnerWithLodging({
    email: "owner-a@test.local",
    lodgingName: "Logement A",
    isDefault: true
  });
}

export async function createOwnerB() {
  return createOwnerWithLodging({
    email: "owner-b@test.local",
    lodgingName: "Logement B"
  });
}

/** Établissement visible pour les routes publiques (calendrier, login anonyme). */
export async function seedVisibleEstablishment(name = "Logement public") {
  return prisma.establishment.create({
    data: {
      name,
      slug: testSlug(name),
      isDefault: true,
      isVisible: true,
      publicationStatus: "PUBLISHED",
      calendarUpdatedAt: new Date(),
      settings: { create: { studioName: name, city: "Balaruc-les-Bains", equipments: [] } }
    }
  });
}
