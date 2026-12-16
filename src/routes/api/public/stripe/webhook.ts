import { createFileRoute } from "@tanstack/react-router";

/**
 * Webhook de Stripe.
 * Verifica la cabecera `Stripe-Signature`, reconsulta el evento en la API
 * y actualiza el estado del envío + notifica al usuario.
 */
export const Route = createFileRoute("/api/public/stripe/webhook")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { logAndAlertSecurityEvent, checkRateLimit, getClientIp } =
          await import("@/lib/security.server");

        const ip = getClientIp(request);
        const rl = checkRateLimit(`stripe_webhook:${ip}`, { maxRequests: 120, windowMs: 60 * 1000 });
        if (!rl.ok) {
          await logAndAlertSecurityEvent({
            eventType: "rate_limit_exceeded",
            severity: "warning",
            detail: { webhook: "stripe", ip },
          });
          return new Response("Too Many Requests", { status: 429 });
        }

        const raw = await request.text();
        if (raw.length > 262_144) {
          return new Response("Payload Too Large", { status: 413 });
        }

        const { verifyStripeSignature, fetchStripeEvent, applyStripeEvent } =
          await import("@/lib/stripe.server");

        const verified = await verifyStripeSignature({
          signatureHeader:
            request.headers.get("stripe-signature") ?? request.headers.get("Stripe-Signature"),
          rawBody: raw,
        });
        if (!verified.ok) {
          console.error("Stripe webhook rechazado:", verified.reason);
          await logAndAlertSecurityEvent({
            eventType: "webhook_invalid_signature",
            detail: { webhook: "stripe", reason: verified.reason, ip },
          });
          return new Response("Invalid signature", { status: 401 });
        }

        let body: { id?: string; type?: string; data?: { object?: Record<string, unknown> } } = {};
        try {
          body = JSON.parse(raw) as typeof body;
        } catch {
          return new Response("Invalid payload", { status: 400 });
        }
        if (!body.id) return Response.json({ received: true, ignored: "sin id de evento" });

        // Reconsulta obligatoria en la API de Stripe cuando no hubo firma HMAC verificada.
        const liveEvent = await fetchStripeEvent(body.id);
        if (!verified.verifiedByHmac && !liveEvent) {
          await logAndAlertSecurityEvent({
            eventType: "webhook_invalid_signature",
            severity: "critical",
            detail: { webhook: "stripe", reason: "unverified_event_lookup_failed", eventId: body.id, ip },
          });
          return new Response("Unverified webhook event", { status: 401 });
        }

        const event =
          liveEvent ??
          ({
            id: body.id,
            type: body.type ?? "",
            data: { object: (body.data?.object ?? {}) as Record<string, unknown> },
          } as const);

        const result = await applyStripeEvent(event);
        if (!result.ok)
          console.warn("Stripe webhook:", "reason" in result ? result.reason : result);

        return Response.json({ received: true });
      },
      GET: () => Response.json({ endpoint: "stripe-webhook", status: "ready" }),
    },
  },
});
