/**
 * Motor automático de detección y eliminación de cuentas sospechosas, registros
 * manipulados y tokens adulterados. Diseñado para ejecutarse cada 30 minutos
 * (vía endpoint cron / GitHub Actions / pg_cron) o bajo demanda desde /admin.
 */

const MASTER_ADMIN_EMAIL = "charlesagency4@gmail.com";
const MASTER_ADMIN_ID = "cca63804-b4c1-4221-bbd3-82258545f228";

export const SWEEP_LAST_AT_KEY = "SECURITY_LAST_SWEEP_AT";
export const SWEEP_LAST_RESULT_KEY = "SECURITY_LAST_SWEEP_RESULT";
export const SWEEP_SECRET_KEY = "SECURITY_SWEEP_SECRET";

export type SecuritySweepReport = {
  ok: true;
  ranAt: string;
  triggeredBy: string;
  scannedUsers: number;
  purgedUsers: { id: string; email: string | null; reasons: string[] }[];
  purgedTransfers: number;
  purgedTopups: number;
  purgedKycs: number;
  sanitizedMetadataUsers: number;
  errors: string[];
};

const FAKE_TRANSFER_NOTES = ["rls-verify", "probe"];

function isProtectedAdminUser(userId: string, email: string | null | undefined, adminUserIds: Set<string>): boolean {
  const clean = String(email ?? "").toLowerCase().trim();
  return userId === MASTER_ADMIN_ID || clean === MASTER_ADMIN_EMAIL || adminUserIds.has(userId);
}

async function deleteSuspiciousUserCascade(supabaseAdmin: any, userId: string): Promise<string | null> {
  try {
    const { data: userTransfers } = await supabaseAdmin
      .from("transfers")
      .select("id")
      .eq("user_id", userId);
    const tIds = (userTransfers ?? []).map((t: any) => t.id).filter(Boolean);
    if (tIds.length > 0) {
      await supabaseAdmin.from("transfer_events").delete().in("transfer_id", tIds);
      await supabaseAdmin.from("transfers").delete().in("id", tIds);
    }

    await Promise.all([
      supabaseAdmin.from("topups").delete().eq("user_id", userId),
      supabaseAdmin.from("kyc_submissions").delete().eq("user_id", userId),
      supabaseAdmin.from("wallet_transactions").delete().eq("user_id", userId),
      supabaseAdmin.from("wallets").delete().eq("user_id", userId),
      supabaseAdmin.from("notifications").delete().eq("user_id", userId),
      supabaseAdmin.from("crypto_deposits").delete().eq("user_id", userId),
      supabaseAdmin.from("crypto_withdrawals").delete().eq("user_id", userId),
      supabaseAdmin.from("user_roles").delete().eq("user_id", userId),
      supabaseAdmin.from("integration_credentials").delete().ilike("name", `%${userId}%`),
      supabaseAdmin.from("profiles").delete().eq("id", userId),
    ]);

    const { error } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (error) return error.message;
    return null;
  } catch (err: any) {
    return err?.message ?? String(err);
  }
}

export async function runSecuritySweep(opts?: {
  triggeredBy?: string;
  actorUserId?: string | null;
}): Promise<SecuritySweepReport> {
  const ranAt = new Date().toISOString();
  const triggeredBy = opts?.triggeredBy ?? "cron_30m";
  const errors: string[] = [];

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { verifyAccountEmailAllowed } = await import("@/lib/email-validation.server");
  const { logAndAlertSecurityEvent } = await import("@/lib/security.server");

  // 1. Cargar usuarios y roles reales
  const { data: usersRes, error: listErr } = await supabaseAdmin.auth.admin.listUsers({
    perPage: 1000,
  });
  if (listErr) {
    errors.push(`listUsers: ${listErr.message}`);
  }
  const authUsers = usersRes?.users ?? [];

  const { data: roleRows } = await supabaseAdmin.from("user_roles").select("user_id, role");
  const adminUserIds = new Set<string>(
    (roleRows ?? [])
      .filter((r: any) => r.role === "admin" || r.role === "super_admin")
      .map((r: any) => r.user_id),
  );

  // 2. Detectar transferencias manipuladas o imposibles
  const { data: allTransfers } = await supabaseAdmin
    .from("transfers")
    .select("id, user_id, reference, status, amount_send, amount_receive, total_send, note");

  const suspiciousUserReasons = new Map<string, Set<string>>();
  const addSuspicion = (uid: string | null | undefined, reason: string) => {
    if (!uid) return;
    if (!suspiciousUserReasons.has(uid)) suspiciousUserReasons.set(uid, new Set());
    suspiciousUserReasons.get(uid)!.add(reason);
  };

  const forgedTransferIds: string[] = [];
  for (const t of allTransfers ?? []) {
    const amtSend = Number(t.amount_send ?? 0);
    const amtRecv = Number(t.amount_receive ?? 0);
    const totalSend = Number(t.total_send ?? 0);
    const noteLower = String(t.note ?? "").toLowerCase();
    const isNoteProbe = FAKE_TRANSFER_NOTES.some((k) => noteLower.includes(k));
    const isImpossiblePaid =
      (t.status === "paid" || t.status === "completed") && amtSend >= 50_000 && amtRecv <= 5;
    const isNegativeOrZero = amtSend <= 0 || amtRecv < 0 || totalSend < 0;

    if (isNegativeOrZero || isImpossiblePaid || isNoteProbe) {
      forgedTransferIds.push(t.id);
      addSuspicion(
        t.user_id,
        `forged_transfer:${t.reference}(send=${amtSend},recv=${amtRecv},status=${t.status})`,
      );
    }
  }

  let purgedTransfers = 0;
  if (forgedTransferIds.length > 0) {
    await supabaseAdmin.from("transfer_events").delete().in("transfer_id", forgedTransferIds);
    const { error: delTErr } = await supabaseAdmin
      .from("transfers")
      .delete()
      .in("id", forgedTransferIds);
    if (delTErr) errors.push(`delete transfers: ${delTErr.message}`);
    else purgedTransfers = forgedTransferIds.length;
  }

  // 3. Detectar recargas manipuladas o de prueba
  const { data: allTopups } = await supabaseAdmin
    .from("topups")
    .select("id, user_id, reference, amount, pay_amount");

  const forgedTopupIds: string[] = [];
  for (const tp of allTopups ?? []) {
    const amt = Number(tp.amount ?? 0);
    const payAmt = Number(tp.pay_amount ?? 0);
    const refUpper = String(tp.reference ?? "").toUpperCase();
    if (amt <= 0 || payAmt < 0 || refUpper.includes("PROBE")) {
      forgedTopupIds.push(tp.id);
      addSuspicion(tp.user_id, `forged_topup:${tp.reference}`);
    }
  }

  let purgedTopups = 0;
  if (forgedTopupIds.length > 0) {
    const { error: delTpErr } = await supabaseAdmin
      .from("topups")
      .delete()
      .in("id", forgedTopupIds);
    if (delTpErr) errors.push(`delete topups: ${delTpErr.message}`);
    else purgedTopups = forgedTopupIds.length;
  }

  // 4. Detectar KYC auto-aprobados sin revisor o con documento faltante
  const { data: allKycs } = await supabaseAdmin
    .from("kyc_submissions")
    .select("id, user_id, status, reviewed_by, document_photo_path, document_number");

  const forgedKycIds: string[] = [];
  const kycResetUserIds = new Set<string>();
  for (const k of allKycs ?? []) {
    if (k.status === "approved") {
      const noReviewer = !k.reviewed_by || k.reviewed_by === k.user_id;
      const missingDoc = !k.document_photo_path || String(k.document_number ?? "").trim().length < 3;
      if (noReviewer || missingDoc) {
        forgedKycIds.push(k.id);
        kycResetUserIds.add(k.user_id);
        addSuspicion(k.user_id, "self_approved_kyc");
      }
    }
  }

  let purgedKycs = 0;
  if (forgedKycIds.length > 0) {
    const { error: delKErr } = await supabaseAdmin
      .from("kyc_submissions")
      .delete()
      .in("id", forgedKycIds);
    if (delKErr) errors.push(`delete kycs: ${delKErr.message}`);
    else purgedKycs = forgedKycIds.length;

    for (const uid of kycResetUserIds) {
      if (!isProtectedAdminUser(uid, null, adminUserIds)) {
        await supabaseAdmin.from("profiles").update({ kyc_status: "none" }).eq("id", uid);
      }
    }
  }

  // 5. Auditar todos los usuarios (correos falsos/desechables, inyección de privilegios)
  let sanitizedMetadataUsers = 0;
  for (const u of authUsers) {
    if (isProtectedAdminUser(u.id, u.email, adminUserIds)) continue;

    const cleanEmail = String(u.email ?? "").trim();
    if (cleanEmail) {
      const check = await verifyAccountEmailAllowed(cleanEmail);
      if (!check.ok) {
        addSuspicion(u.id, `disposable_or_invalid_email:${cleanEmail}`);
      }
    }

    const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
    if (meta["is_admin"] === true || meta["admin"] === true) {
      addSuspicion(u.id, "injected_admin_metadata");
    }
  }

  // 6. Eliminar usuarios marcados como intrusos/sospechosos y limpiar metadata en los restantes
  const purgedUsers: SecuritySweepReport["purgedUsers"] = [];
  for (const u of authUsers) {
    if (isProtectedAdminUser(u.id, u.email, adminUserIds)) continue;

    const reasons = suspiciousUserReasons.get(u.id);
    if (reasons && reasons.size > 0) {
      const reasonList = Array.from(reasons);
      const delErr = await deleteSuspiciousUserCascade(supabaseAdmin, u.id);
      if (delErr) {
        errors.push(`deleteUser(${u.id}): ${delErr}`);
      } else {
        purgedUsers.push({ id: u.id, email: u.email ?? null, reasons: reasonList });
      }
      continue;
    }

    // Limpiar cualquier clave de rol residual en user_metadata de cuentas legítimas
    const meta = (u.user_metadata ?? {}) as Record<string, unknown>;
    if (
      "is_admin" in meta ||
      "is_super_agent" in meta ||
      "role" in meta ||
      "admin" in meta
    ) {
      const nextMeta = { ...meta };
      delete nextMeta["is_admin"];
      delete nextMeta["is_super_agent"];
      delete nextMeta["role"];
      delete nextMeta["admin"];
      try {
        await supabaseAdmin.auth.admin.updateUserById(u.id, { user_metadata: nextMeta });
        sanitizedMetadataUsers += 1;
      } catch {}
    }
  }

  // 7. Guardar estado del último escaneo y disparar alerta si se eliminaron amenazas
  const summaryPayload = {
    ranAt,
    triggeredBy,
    scannedUsers: authUsers.length,
    purgedUsersCount: purgedUsers.length,
    purgedTransfers,
    purgedTopups,
    purgedKycs,
    sanitizedMetadataUsers,
    errors,
  };

  try {
    await supabaseAdmin.from("integration_credentials").upsert(
      [
        {
          name: SWEEP_LAST_AT_KEY,
          value: ranAt,
          updated_at: ranAt,
          updated_by: opts?.actorUserId ?? null,
        },
        {
          name: SWEEP_LAST_RESULT_KEY,
          value: JSON.stringify(summaryPayload),
          updated_at: ranAt,
          updated_by: opts?.actorUserId ?? null,
        },
      ],
      { onConflict: "name" },
    );
  } catch (e: any) {
    errors.push(`save sweep status: ${e?.message ?? String(e)}`);
  }

  if (purgedUsers.length > 0 || purgedTransfers > 0 || purgedTopups > 0 || purgedKycs > 0) {
    await logAndAlertSecurityEvent({
      eventType: "security_sweep_purged",
      severity: "critical",
      userId: opts?.actorUserId ?? null,
      detail: {
        ...summaryPayload,
        purgedUsers,
      },
    });
  }

  return {
    ok: true,
    ranAt,
    triggeredBy,
    scannedUsers: authUsers.length,
    purgedUsers,
    purgedTransfers,
    purgedTopups,
    purgedKycs,
    sanitizedMetadataUsers,
    errors,
  };
}
