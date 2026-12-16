import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseStripeCredentialsInput, type StripeCredentialsInput } from "@/lib/stripe.schemas";

/** Estado de configuración de Stripe (solo administradores). */
export const stripeStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) throw new Error("No autorizado");
    const { stripeStatusInfo } = await import("@/lib/stripe.server");
    return stripeStatusInfo();
  });

/** Guardar manualmente las credenciales de Stripe (solo administradores). */
export const stripeSaveCredentials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: StripeCredentialsInput) => parseStripeCredentialsInput(input))
  .handler(async ({ data, context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) throw new Error("No autorizado");
    const { saveStripeCred } = await import("@/lib/stripe.server");
    for (const [name, value] of Object.entries(data)) {
      if (value === undefined) continue;
      await saveStripeCred(name, value.trim(), context.userId, context.supabase);
    }
    return { ok: true };
  });

const CARD_METHODS = ["card", "tarjeta", "mercado_pago", "mercadopago"];

async function getAuthorizedTransfer(
  transferId: string,
  context: { supabase: any; userId: string; claims?: any },
) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { verifyIsAdmin } = await import("@/lib/admin.server");
  const isAdmin = await verifyIsAdmin(context);

  let t: any = null;
  try {
    const { data: tClient } = await context.supabase
      .from("transfers")
      .select("*")
      .eq("id", transferId)
      .maybeSingle();
    if (tClient && (tClient.user_id === context.userId || isAdmin)) {
      t = tClient;
    }
  } catch {}

  if (!t) {
    try {
      const { data: tAdmin } = await supabaseAdmin
        .from("transfers")
        .select("*")
        .eq("id", transferId)
        .maybeSingle();
      if (tAdmin && (tAdmin.user_id === context.userId || isAdmin)) {
        t = tAdmin;
      }
    } catch {}
  }

  return t;
}

/** Inicia el pago con Stripe (países fuera de México) y retorna la URL de checkout. */
export const stripeInitiatePayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: { transferId: string }) => {
    const id = String(input?.transferId ?? "").trim();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      throw new Error("ID de transferencia inválido.");
    }
    return { transferId: id };
  })
  .handler(async ({ data, context }) => {
    const { checkRateLimit } = await import("@/lib/security.server");
    const rl = checkRateLimit(`stripe_init:${context.userId}`, {
      maxRequests: 20,
      windowMs: 60 * 1000,
    });
    if (!rl.ok) {
      throw new Error("Demasiadas solicitudes de pago. Espera un minuto e inténtalo de nuevo.");
    }

    const transfer = await getAuthorizedTransfer(data.transferId, context);

    if (!transfer) throw new Error("Transferencia no encontrada");
    if (transfer.status !== "awaiting_payment" && transfer.status !== "created") {
      throw new Error("Este envío ya no está pendiente de pago.");
    }
    if (!CARD_METHODS.includes(transfer.payment_method)) {
      throw new Error("Este método de pago no usa tarjeta");
    }
    if (transfer.origin_country === "MX") {
      throw new Error("Los envíos desde México se pagan con Mercado Pago, no con Stripe");
    }
    if (Number(transfer.total_send) <= 0) {
      throw new Error("El monto del envío debe ser mayor a 0.");
    }

    const email = context.claims?.email as string | undefined;
    const base = process.env["PUBLIC_URL"] || "https://tchotcho.app";

    const { createStripeCheckoutSession } = await import("@/lib/stripe.server");
    const result = await createStripeCheckoutSession({
      transferId: transfer.id,
      reference: transfer.reference,
      amount: Number(transfer.total_send),
      currency: transfer.send_currency,
      description: `Envío ${transfer.reference} a ${transfer.recipient_name}`,
      ...(email ? { buyerEmail: email } : {}),
      successUrl: `${base}/transferencia/${transfer.id}?payment=success`,
      cancelUrl: `${base}/transferencia/${transfer.id}?payment=failure`,
    });

    if (!result.ok) throw new Error(result.error);
    return { checkoutUrl: result.checkoutUrl };
  });
