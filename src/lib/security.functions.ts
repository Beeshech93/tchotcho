import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export const getSecurityDashboardState = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) {
      throw new Error("Solo administradores autorizados.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { SWEEP_LAST_AT_KEY, SWEEP_LAST_RESULT_KEY, SWEEP_SECRET_KEY } = await import(
      "@/lib/security-sweep.server"
    );

    const [{ data: events }, { data: credRows }] = await Promise.all([
      supabaseAdmin
        .from("security_events")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(50),
      supabaseAdmin
        .from("integration_credentials")
        .select("name, value")
        .in("name", [SWEEP_LAST_AT_KEY, SWEEP_LAST_RESULT_KEY, SWEEP_SECRET_KEY]),
    ]);

    const credMap = new Map<string, string>();
    for (const row of credRows ?? []) {
      if (row.value) credMap.set(row.name, row.value);
    }

    let lastResult: any = null;
    try {
      const raw = credMap.get(SWEEP_LAST_RESULT_KEY);
      if (raw) lastResult = JSON.parse(raw);
    } catch {}

    return {
      events: events ?? [],
      lastSweepAt: credMap.get(SWEEP_LAST_AT_KEY) ?? null,
      lastResult,
      hasCronSecret: Boolean(process.env["CRON_SECRET"] || credMap.get(SWEEP_SECRET_KEY)),
    };
  });

export const runSecuritySweepNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) {
      throw new Error("Solo administradores autorizados.");
    }

    const { checkRateLimit } = await import("@/lib/security.server");
    const rl = checkRateLimit(`manual_sweep:${context.userId}`, {
      maxRequests: 10,
      windowMs: 60 * 1000,
    });
    if (!rl.ok) {
      throw new Error("Espera un momento antes de ejecutar otro barrido manual.");
    }

    const { runSecuritySweep } = await import("@/lib/security-sweep.server");
    return runSecuritySweep({
      triggeredBy: "admin_manual",
      actorUserId: context.userId,
    });
  });

export const generateSecuritySweepSecret = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) {
      throw new Error("Solo administradores autorizados.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { SWEEP_SECRET_KEY } = await import("@/lib/security-sweep.server");
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const secret = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

    const { error } = await supabaseAdmin.from("integration_credentials").upsert(
      {
        name: SWEEP_SECRET_KEY,
        value: secret,
        updated_at: new Date().toISOString(),
        updated_by: context.userId,
      },
      { onConflict: "name" },
    );
    if (error) throw new Error(error.message);

    return { ok: true as const, secret };
  });
