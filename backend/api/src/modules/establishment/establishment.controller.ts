import type { Response } from "express";
import type { AuthedRequest } from "../../middleware/auth.js";
import { PUBLIC_REVIEWS_PAGE_SIZE, parsePage, parseSearch } from "../../shared/pagination.js";
import { asyncHandler, routeParam } from "../../shared/http.js";
import { extraAttachments, readPayload } from "../../shared/mailAttachments.js";
import { clearPublicEstablishmentCookie, readPublicEstablishmentId, setPublicEstablishmentCookie } from "../../shared/publicEstablishmentCookie.js";
import {
  AttachOwnerBodySchema,
  CreateEstablishmentBodySchema,
  CreateMonthlyTenantBodySchema,
  CreateOwnerBodySchema,
  UpdateOwnerBodySchema,
  SendMonthlyQuittanceBodySchema,
  AssignManagerBodySchema,
  CreateDirectoryOwnerBodySchema,
  CreateDirectoryTenantBodySchema,
  CreateManagerBodySchema,
  NewAccountSchema,
  OwnerSignatureBodySchema,
  SendAccountConfirmationBodySchema,
  UpdateDirectoryOwnerBodySchema,
  UpdateDirectoryTenantBodySchema,
  UpdateEstablishmentBodySchema,
  UpdateMonthlyTenantBodySchema,
  PublicEstablishmentQuerySchema,
  PublishBodySchema
} from "./establishment.dto.js";
import { joinTenantNames, renderQuittancePdf } from "../mail/quittancePdf.js";
import type { EstablishmentService } from "./establishment.service.js";

export class EstablishmentController {
  constructor(private readonly establishments: EstablishmentService) {}

  publicList = asyncHandler(async (req, res) => {
    const query = PublicEstablishmentQuerySchema.parse(req.query);
    return res.json(await this.establishments.listPublicCards(query, "seasonal"));
  });

  publicMonthlyList = asyncHandler(async (req, res) => {
    const query = PublicEstablishmentQuerySchema.parse(req.query);
    return res.json(await this.establishments.listPublicCards(query, "monthly"));
  });

  publicBySlug = asyncHandler(async (req, res) => {
    return res.json(await this.establishments.getPublicBySlug(routeParam(req, "slug")));
  });

  publicReviews = asyncHandler(async (req, res) => {
    return res.json(await this.establishments.listPublicReviews(routeParam(req, "slug"), parsePage(req.query, PUBLIC_REVIEWS_PAGE_SIZE)));
  });

  publicSitemap = asyncHandler(async (_req, res) => {
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    return res.send(await this.establishments.publicSitemapXml());
  });

  publicRobots = asyncHandler(async (_req, res) => {
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    return res.send("User-agent: *\nAllow: /\nSitemap: https://www.balaruc.fr/sitemap.xml\n");
  });

  publicVisit = asyncHandler(async (req, res) => {
    const picked = readPublicEstablishmentId(req);
    if (!picked) return res.json({ establishmentId: null });
    const rows = [
      ...(await this.establishments.listPublicCards()),
      ...(await this.establishments.listPublicCards({}, "monthly"))
    ];
    if (!rows.some((row) => row.id === picked)) {
      clearPublicEstablishmentCookie(res);
      return res.json({ establishmentId: null });
    }
    return res.json({ establishmentId: picked });
  });

  choosePublic = asyncHandler(async (req, res) => {
    const id = routeParam(req, "id");
    const rows = [
      ...(await this.establishments.listPublicCards()),
      ...(await this.establishments.listPublicCards({}, "monthly"))
    ];
    if (!rows.some((row) => row.id === id)) return res.status(404).json({ error: "NOT_FOUND" });
    setPublicEstablishmentCookie(res, id);
    return res.json({ ok: true, establishmentId: id });
  });

  clearPublic = asyncHandler(async (_req, res) => {
    clearPublicEstablishmentCookie(res);
    return res.json({ ok: true });
  });

  images = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.publishedImages(req.auth!.sub, req.auth!.role, routeParam(req, "id")));
  });

  directory = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.directoryPage(req.auth!.sub, req.auth!.role, parsePage(req.query), parseSearch(req.query)));
  });

  createDirectoryOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateDirectoryOwnerBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.createDirectoryOwner(req.auth!.sub, req.auth!.role, body));
  });

  createDirectoryTenant = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateDirectoryTenantBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.createDirectoryTenant(req.auth!.sub, req.auth!.role, body));
  });

  createManager = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateManagerBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.createManager(req.auth!.sub, req.auth!.role, body));
  });

  assignManager = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = AssignManagerBodySchema.parse(req.body);
    return res.json(await this.establishments.assignManager(req.auth!.sub, req.auth!.role, routeParam(req, "managerId"), body));
  });

  createOwnerAccount = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = NewAccountSchema.parse(req.body);
    return res.status(201).json(await this.establishments.createOwnerAccount(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId"), body));
  });

  createTenantAccount = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = NewAccountSchema.parse(req.body);
    return res.status(201).json(await this.establishments.createTenantAccount(req.auth!.sub, req.auth!.role, routeParam(req, "tenantId"), body));
  });

  sendOwnerConfirmation = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = SendAccountConfirmationBodySchema.parse(req.body);
    return res.json(await this.establishments.sendOwnerConfirmation(routeParam(req, "ownerId"), body));
  });

  sendTenantConfirmation = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = SendAccountConfirmationBodySchema.parse(req.body);
    return res.json(await this.establishments.sendTenantConfirmation(routeParam(req, "tenantId"), body));
  });

  ownerSignature = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const png = await this.establishments.readOwnerSignature(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId"));
    res.setHeader("Content-Type", "image/png");
    res.setHeader("Cache-Control", "private, no-cache");
    return res.send(png);
  });

  saveOwnerSignature = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = OwnerSignatureBodySchema.parse(req.body);
    return res.json(await this.establishments.saveOwnerSignature(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId"), body.png));
  });

  clearOwnerSignature = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.clearOwnerSignature(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId")));
  });

  updateDirectoryOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = UpdateDirectoryOwnerBodySchema.parse(req.body);
    return res.json(await this.establishments.updateDirectoryOwner(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId"), body));
  });

  updateDirectoryTenant = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = UpdateDirectoryTenantBodySchema.parse(req.body);
    return res.json(await this.establishments.updateDirectoryTenant(req.auth!.sub, req.auth!.role, routeParam(req, "tenantId"), body));
  });

  listOwners = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.listOwners(req.auth!.sub, req.auth!.role));
  });

  createOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateOwnerBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.createOwner(req.auth!.sub, req.auth!.role, body));
  });

  updateOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = UpdateOwnerBodySchema.parse(req.body);
    return res.json(await this.establishments.updateOwner(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId"), body));
  });

  deleteOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.deleteOwner(req.auth!.sub, req.auth!.role, routeParam(req, "ownerId")));
  });

  attachOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = AttachOwnerBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.attachOwner(req.auth!.sub, req.auth!.role, routeParam(req, "id"), body.ownerId));
  });

  detachOwner = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.detachOwner(req.auth!.sub, req.auth!.role, routeParam(req, "id"), routeParam(req, "ownerId")));
  });

  list = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.list(req.auth!.sub, req.auth!.role));
  });

  create = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateEstablishmentBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.create(req.auth!.sub, req.auth!.role, body));
  });

  activate = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.activate(req.auth!.sub, req.auth!.role, routeParam(req, "id")));
  });

  remove = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.remove(req.auth!.sub, req.auth!.role, routeParam(req, "id")));
  });

  update = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = UpdateEstablishmentBodySchema.parse(req.body);
    return res.json(await this.establishments.update(req.auth!.sub, req.auth!.role, routeParam(req, "id"), body));
  });

  requestPublication = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.requestPublication(req.auth!.sub, req.auth!.role, routeParam(req, "id")));
  });

  publish = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.publish(req.auth!.sub, req.auth!.role, routeParam(req, "id"), PublishBodySchema.parse(req.body ?? {}).acceptEmpty));
  });

  archive = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.setArchived(req.auth!.sub, req.auth!.role, routeParam(req, "id"), true));
  });

  unarchive = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.setArchived(req.auth!.sub, req.auth!.role, routeParam(req, "id"), false));
  });

  requestWithdrawal = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.requestWithdrawal(req.auth!.sub, req.auth!.role, routeParam(req, "id")));
  });

  approveWithdrawal = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.approveWithdrawal(req.auth!.sub, req.auth!.role, routeParam(req, "id")));
  });

  verifyOwnerIdentity = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.verifyOwnerIdentity(req.auth!.role, routeParam(req, "ownerId")));
  });

  createTenant = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateMonthlyTenantBodySchema.parse(req.body);
    return res.status(201).json(await this.establishments.createTenant(req.auth!.sub, req.auth!.role, routeParam(req, "id"), body));
  });

  deleteTenant = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.deleteTenant(req.auth!.sub, req.auth!.role, routeParam(req, "id"), routeParam(req, "tenantId")));
  });

  tenantFile = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.establishments.tenantFile(req.auth!.sub, req.auth!.role, routeParam(req, "id"), routeParam(req, "tenantId")));
  });

  updateTenant = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = UpdateMonthlyTenantBodySchema.parse(req.body);
    return res.json(await this.establishments.updateTenant(req.auth!.sub, req.auth!.role, routeParam(req, "id"), routeParam(req, "tenantId"), body));
  });

  resendReceipt = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(
      await this.establishments.resendReceipt(
        req.auth!.sub,
        req.auth!.role,
        routeParam(req, "id"),
        routeParam(req, "tenantId"),
        routeParam(req, "receiptId")
      )
    );
  });

  sendMonthlyQuittance = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = SendMonthlyQuittanceBodySchema.parse(readPayload(req));
    return res.json(await this.establishments.sendMonthlyQuittance(req.auth!.sub, req.auth!.role, body, extraAttachments(req)));
  });

  previewMonthlyQuittance = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = SendMonthlyQuittanceBodySchema.parse(req.body);
    if (req.auth!.role === "MANAGER") {
      return res.status(403).json({ error: "FORBIDDEN" });
    }
    if (body.establishmentId) {
      await this.establishments.assertManagerAccess(req.auth!.sub, req.auth!.role, body.establishmentId);
    }
    const signatures = body.establishmentId
      ? await this.establishments.quittanceSignatures(body.establishmentId, req.auth!.sub, req.auth!.role)
      : [];
    const occupants = (body.occupants ?? [])
      .filter((person) => person.tenantName.trim())
      .map((person) => ({
        name: person.tenantName.trim(),
        email: person.tenantEmail.trim() || undefined,
        phone: person.phone?.trim() || undefined
      }));
    const tenantName = occupants.length > 1 ? joinTenantNames(occupants.map((person) => person.name)) : body.tenantName;
    const pdf = await renderQuittancePdf({ ...body, tenantName, occupants: occupants.length ? occupants : undefined, signatures });
    const full = body.receivedCents >= body.rentCents + body.chargesCents;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename="${full ? "quittance" : "recu"}-loyer.pdf"`);
    return res.send(pdf);
  });
}
