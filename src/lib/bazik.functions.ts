import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { parseBazikCredentialsInput, type BazikCredentialsInput } from "@/lib/bazik.schemas";

const syncBalanceSchema = z.object({
  manualBalance: z.number().nonnegative().optional(),
});

async function requireAdmin(context: { supabase: unknown; userId: string }) {
  const { verifyIsAdmin } = await import("@/lib/admin.server");
  const isAdmin = await verifyIsAdmin(context as any);
  if (!isAdmin) throw new Error("No autorizado");
}

/** Estado de configuración y autenticación del conector Bazik (solo administradores). */
export const bazikStatus = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    const { bazikStatusInfo } = await import("@/lib/bazik.server");
    return bazikStatusInfo(context.supabase, context.userId);
  });

/** Consulta el saldo de Bazik vía API o lee el último saldo disponible. */
export const bazikGetBalance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    const { bazikFetchBalance } = await import("@/lib/bazik.server");
    return bazikFetchBalance(context.supabase);
  });

/** Consulta y sincroniza el saldo operativo real de Bazik con las billeteras HTG de los administradores. */
export const bazikSyncBalance = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input?: z.infer<typeof syncBalanceSchema>) =>
    input ? syncBalanceSchema.parse(input) : {},
  )
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { bazikSyncBalanceToAdmin } = await import("@/lib/bazik.server");
    const res = await bazikSyncBalanceToAdmin({
      userId: context.userId,
      ...(typeof data?.manualBalance === "number" ? { targetBalance: data.manualBalance } : {}),
      client: context.supabase,
    });

    return {
      ok: true,
      balance: res.syncedBalance,
      source: res.source,
      message: res.message,
    };
  });

/** Prueba la autenticación contra Bazik forzando un nuevo token (solo administradores). */
export const bazikTestAuth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    await requireAdmin(context);
    const { bazikAuthenticate } = await import("@/lib/bazik.server");
    return bazikAuthenticate(true, context.supabase);
  });

/** Guarda manualmente las credenciales de Bazik (solo administradores). */
export const bazikSaveCredentials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: BazikCredentialsInput) => parseBazikCredentialsInput(input))
  .handler(async ({ data, context }) => {
    await requireAdmin(context);
    const { saveStoredCred, clearBazikTokenCache } = await import("@/lib/bazik.server");
    for (const [name, value] of Object.entries(data)) {
      if (value === undefined) continue;
      await saveStoredCred(name, value.trim(), context.userId, context.supabase);
    }
    clearBazikTokenCache();
    try {
      await saveStoredCred("BAZIK_CACHED_TOKEN", "", context.userId, context.supabase);
    } catch {
      // ignore
    }
    return { ok: true };
  });
