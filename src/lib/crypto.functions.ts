import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type PayWithdrawalInput = { withdrawalId: string };

function parseInput(input: PayWithdrawalInput): PayWithdrawalInput {
  const id = String(input?.withdrawalId ?? "").trim();
  if (!id) throw new Error("Falta el retiro");
  return { withdrawalId: id };
}

/** Paga un retiro a MonCash / NatCash usando Bazik (solo staff). */
export const payCryptoWithdrawal = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(parseInput)
  .handler(async ({ data, context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    const isAdmin = await verifyIsAdmin(context);
    if (!isAdmin) throw new Error("Solo administradores pueden autorizar pagos de retiros.");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: row, error } = await supabaseAdmin
      .from("crypto_withdrawals")
      .select("*")
      .eq("id", data.withdrawalId)
      .maybeSingle();
    if (error || !row) throw new Error("Retiro no encontrado");
    if (row.kind !== "moncash" && row.kind !== "natcash") {
      throw new Error("Solo los retiros MonCash o NatCash se pueden pagar por este medio");
    }
    if (row.status !== "pending") {
      throw new Error("Retiro ya procesado o en curso");
    }

    // Bloqueo atómico optimista para evitar pagos duplicados por peticiones concurrentes
    const { data: lockedRows, error: lockErr } = await supabaseAdmin
      .from("crypto_withdrawals")
      .update({ status: "processing", updated_at: new Date().toISOString() })
      .eq("id", row.id)
      .eq("status", "pending")
      .select("id");
    if (lockErr || !lockedRows || lockedRows.length === 0) {
      throw new Error("Este retiro ya está siendo procesado.");
    }

    // Bazik requiere nombre y apellido del destinatario; lo tomamos del perfil del usuario.
    const { data: profile } = await supabaseAdmin
      .from("profiles")
      .select("full_name")
      .eq("id", row.user_id)
      .maybeSingle();

    const { bazikPayout } = await import("@/lib/bazik.server");
    const result = await bazikPayout({
      provider: row.kind,
      phone: row.destination,
      amount: Number(row.amount_htg),
      currency: "HTG",
      reference: row.reference,
      recipientName: profile?.full_name || "Cliente Tcho-Tcho",
    });

    if (!result.ok) {
      await context.supabase.rpc("settle_crypto_withdrawal", {
        _id: row.id,
        _status: "rejected",
        _notes: `Rechazado por Bazik: ${result.error || "Operación no efectiva"}`,
        _provider_ref: row.reference,
      });
      return { ok: false, error: result.error };
    }

    await context.supabase.rpc("settle_crypto_withdrawal", {
      _id: row.id,
      _status: "completed",
      _notes: "Pagado vía Bazik",
      _provider_ref: result.providerReference ?? row.reference,
    });

    return { ok: true, providerReference: result.providerReference ?? row.reference };
  });
