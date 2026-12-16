import { createFileRoute } from "@tanstack/react-router";

async function authorizeCronRequest(request: Request): Promise<boolean> {
  const { timingSafeStringEqual } = await import("@/lib/security.server");
  const { SWEEP_SECRET_KEY } = await import("@/lib/security-sweep.server");
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const url = new URL(request.url);
  const authHeader = request.headers.get("authorization") ?? "";
  const bearerToken = authHeader.toLowerCase().startsWith("bearer ")
    ? authHeader.slice(7).trim()
    : "";
  const provided =
    bearerToken ||
    request.headers.get("x-cron-secret")?.trim() ||
    request.headers.get("x-webhook-secret")?.trim() ||
    url.searchParams.get("secret")?.trim() ||
    "";

  if (!provided) return false;

  const envSecret = process.env["CRON_SECRET"]?.trim();
  if (envSecret && timingSafeStringEqual(provided, envSecret)) {
    return true;
  }

  const { data: credRows } = await supabaseAdmin
    .from("integration_credentials")
    .select("name, value")
    .in("name", [SWEEP_SECRET_KEY, "WELCOME_WEBHOOK_SECRET"]);

  for (const row of credRows ?? []) {
    if (row.value && timingSafeStringEqual(provided, String(row.value).trim())) {
      return true;
    }
  }

  return false;
}

async function handleSweepRequest(request: Request) {
  const { checkRateLimit, getClientIp, logAndAlertSecurityEvent } = await import(
    "@/lib/security.server"
  );

  const ip = getClientIp(request);
  const rl = checkRateLimit(`security_sweep:${ip}`, {
    maxRequests: 15,
    windowMs: 60 * 1000,
  });
  if (!rl.ok) {
    return new Response("Too Many Requests", { status: 429 });
  }

  const authorized = await authorizeCronRequest(request);
  if (!authorized) {
    await logAndAlertSecurityEvent({
      eventType: "unauthorized_action",
      severity: "warning",
      detail: { endpoint: "/api/public/security/sweep", ip },
    });
    return new Response("Unauthorized", { status: 401 });
  }

  const { runSecuritySweep } = await import("@/lib/security-sweep.server");
  const report = await runSecuritySweep({ triggeredBy: "cron_30m" });
  return Response.json(report);
}

/**
 * Endpoint programado (cron cada 30 minutos) para detectar y eliminar
 * automáticamente cuentas falsas/desechables, KYC auto-aprobados y registros
 * manipulados. Protegido por CRON_SECRET o SECURITY_SWEEP_SECRET.
 */
export const Route = createFileRoute("/api/public/security/sweep")({
  server: {
    handlers: {
      GET: ({ request }) => handleSweepRequest(request),
      POST: ({ request }) => handleSweepRequest(request),
    },
  },
});
