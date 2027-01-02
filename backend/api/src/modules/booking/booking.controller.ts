import { mediaHeaders } from "../../middleware/security.js";
import type { Response } from "express";
import type { AuthedRequest } from "../../middleware/auth.js";
import { extraAttachments, readPayload } from "../../shared/mailAttachments.js";
import { parseBookingFilter, parsePage, parseRange } from "../../shared/pagination.js";
import { asyncHandler, routeParam } from "../../shared/http.js";
import {
  AdminCreateBookingBodySchema,
  AdminUpdateBookingBodySchema,
  ClientInvitationDecisionSchema,
  ClientInvitationDetailsSchema,
  CreateBookingBodySchema,
  DecisionDetailsSchema,
  PriceProposalBodySchema,
  PriceProposalDecisionSchema,
  PublicPriceDecisionSchema,
  ProposeBookingBodySchema,
  PublicBookingRequestBodySchema,
  SendQuittanceBodySchema,
  SetBookingStatusBodySchema
} from "./booking.dto.js";
import type { BookingService } from "./booking.service.js";

export class BookingController {
  constructor(private readonly bookings: BookingService) {}

  publicRequest = asyncHandler(async (req, res) => {
    const body = PublicBookingRequestBodySchema.parse(req.body);
    const result = await this.bookings.createPublicRequest(body);
    if ("verificationRequired" in result) return res.json(result);
    return res.json({
      ok: result.ok,
      bookingId: result.bookingId,
      conversationId: result.conversationId
    });
  });

  create = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = CreateBookingBodySchema.parse(req.body);
    const booking = await this.bookings.createAuthenticated(req.auth!.sub, req.auth!.role, body);
    return res.json(booking);
  });

  listMine = asyncHandler(async (req: AuthedRequest, res: Response) => {
    return res.json(await this.bookings.listMine(req.auth!.sub, parsePage(req.query)));
  });

  adminList = asyncHandler(async (req: AuthedRequest, res) => {
    return res.json(await this.bookings.adminList(req.auth!.role, parsePage(req.query), parseRange(req.query), parseBookingFilter(req.query)));
  });

  adminClients = asyncHandler(async (req: AuthedRequest, res) => {
    return res.json(await this.bookings.listClients(req.auth!.role));
  });

  adminClientInvitations = asyncHandler(async (_req: AuthedRequest, res) => {
    return res.json(await this.bookings.listClientInvitations());
  });

  invitationDetails = asyncHandler(async (req, res) => {
    const body = ClientInvitationDetailsSchema.parse(req.body);
    res.setHeader("Cache-Control", "no-store");
    return res.json(await this.bookings.clientInvitationDetails(routeParam(req, "id"), body.token));
  });

  invitationDecision = asyncHandler(async (req, res) => {
    const body = ClientInvitationDecisionSchema.parse(req.body);
    res.setHeader("Cache-Control", "no-store");
    return res.json(await this.bookings.decideClientInvitation(routeParam(req, "id"), body.token, body.accept, body));
  });

  adminCreate = asyncHandler(async (req: AuthedRequest, res) => {
    const body = AdminCreateBookingBodySchema.parse(req.body);
    return res.status(201).json(await this.bookings.createForClient(body, req.auth!.role));
  });

  adminUpdate = asyncHandler(async (req: AuthedRequest, res) => {
    const body = AdminUpdateBookingBodySchema.parse(req.body);
    return res.json(await this.bookings.updateForAdmin(routeParam(req, "id"), body, req.auth!.role));
  });

  savePlatformImage = asyncHandler(async (req, res) => {
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const contentType = String(req.header("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
    return res.json(await this.bookings.savePlatformImage(routeParam(req, "id"), bytes, contentType));
  });

  platformImage = asyncHandler(async (req, res) => {
    const image = await this.bookings.readPlatformImage(routeParam(req, "id"));
    mediaHeaders(res, image.type, new Set(["image/jpeg", "image/png", "image/webp"]));
    res.setHeader("Cache-Control", "private, max-age=60");
    return res.send(image.body);
  });

  remove = asyncHandler(async (req, res) => {
    return res.json(await this.bookings.remove(routeParam(req, "id")));
  });

  setStatus = asyncHandler(async (req, res) => {
    const body = SetBookingStatusBodySchema.parse(req.body);
    return res.json(await this.bookings.setStatus(routeParam(req, "id"), body));
  });

  adminDetail = asyncHandler(async (req: AuthedRequest, res) => {
    return res.json(await this.bookings.adminDetail(routeParam(req, "id"), req.auth!.role));
  });

  sendEmail = asyncHandler(async (req: AuthedRequest, res) => {
    return res.json(await this.bookings.sendEmail(routeParam(req, "id"), req.auth!.role));
  });

  propose = asyncHandler(async (req: AuthedRequest, res) => {
    const body = ProposeBookingBodySchema.parse(req.body);
    return res.json(await this.bookings.propose(routeParam(req, "id"), body, req.auth!.role));
  });

  proposePrice = asyncHandler(async (req, res) => {
    const body = PriceProposalBodySchema.parse(req.body);
    return res.json(await this.bookings.proposePrice(routeParam(req, "id"), body));
  });

  decisionDetails = asyncHandler(async (req, res) => {
    const body = DecisionDetailsSchema.parse(req.body);
    res.setHeader("Cache-Control", "no-store");
    return res.json(await this.bookings.decisionDetails(routeParam(req, "id"), body.token, body.kind));
  });

  decidePrice = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = PriceProposalDecisionSchema.parse(req.body);
    return res.json(await this.bookings.decidePrice(req.auth!.sub, routeParam(req, "id"), body));
  });

  publicDecidePrice = asyncHandler(async (req, res) => {
    const body = PublicPriceDecisionSchema.parse(req.body);
    return res.json(await this.bookings.decidePriceWithToken(routeParam(req, "id"), body.token, body.accept, body.expected));
  });

  decideExtension = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = PriceProposalDecisionSchema.parse(req.body);
    return res.json(await this.bookings.decideExtension(req.auth!.sub, routeParam(req, "id"), body));
  });

  publicDecideExtension = asyncHandler(async (req, res) => {
    const body = PublicPriceDecisionSchema.parse(req.body);
    return res.json(await this.bookings.decideExtensionWithToken(routeParam(req, "id"), body.token, body.accept, body.expected));
  });

  contract = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const pdf = await this.bookings.readContract(req.auth!.sub, routeParam(req, "id"));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", 'inline; filename="contrat-location.pdf"');
    return res.send(pdf);
  });

  sendQuittance = asyncHandler(async (req: AuthedRequest, res: Response) => {
    const body = SendQuittanceBodySchema.parse(readPayload(req));
    return res.json(
      await this.bookings.sendQuittance(routeParam(req, "id"), body, extraAttachments(req), {
        userId: req.auth!.sub,
        role: req.auth!.role
      })
    );
  });
}
