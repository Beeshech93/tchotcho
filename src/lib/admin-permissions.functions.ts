import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export type AdminTabId =
  | "resumen"
  | "servicios"
  | "contabilidad"
  | "soporte"
  | "banner"
  | "mercadopago"
  | "stripe"
  | "resend"
  | "bulk-email"
  | "security"
  | "operators"
  | "topup-rates"
  | "dingconnect"
  | "cripto"
  | "bazik"
  | "kyc"
  | "tx"
  | "recargas"
  | "usuarios"
  | "tarifas"
  | "migracion"
  | "redes";

export interface AdminPermissionsConfig {
  isSuperAdmin: boolean;
  allowedTabs: AdminTabId[];
  tenantId?: string | undefined;
  tenantSlug?: string | undefined;
  tenantName?: string | undefined;
  updatedAt?: string | undefined;
  updatedBy?: string | undefined;
}

export const ALL_ADMIN_TAB_IDS: AdminTabId[] = [
  "resumen",
  "servicios",
  "contabilidad",
  "soporte",
  "banner",
  "mercadopago",
  "stripe",
  "resend",
  "bulk-email",
  "security",
  "operators",
  "topup-rates",
  "dingconnect",
  "cripto",
  "bazik",
  "kyc",
  "tx",
  "recargas",
  "usuarios",
  "tarifas",
  "migracion",
  "redes",
];

const MASTER_ADMIN_EMAILS = ["charlesagency4@gmail.com"];

const MASTER_ADMIN_USER_IDS = ["cca63804-b4c1-4221-bbd3-82258545f228"];

export function isMasterSuperAdmin(user: {
  id?: string;
  email?: string | null;
  phone?: string | null;
}): boolean {
  if (!user) return false;
  const email = String(user.email ?? "")
    .toLowerCase()
    .trim();
  return (
    MASTER_ADMIN_EMAILS.includes(email) ||
    (Boolean(user.id) && MASTER_ADMIN_USER_IDS.includes(String(user.id)))
  );
}

export function getAdminPermissionsStorageKey(userId: string): string {
  return `ADMIN_PERMISSIONS_${userId}`;
}

/**
 * Obtiene los permisos del administrador actual autenticado.
 */
export const getMyPermissions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<AdminPermissionsConfig> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Verificar si es el Super Admin maestro por correo o ID
    const email = String(context.claims?.email ?? "")
      .toLowerCase()
      .trim();
    if (
      MASTER_ADMIN_EMAILS.includes(email) ||
      MASTER_ADMIN_USER_IDS.includes(context.userId)
    ) {
      return { isSuperAdmin: true, allowedTabs: ALL_ADMIN_TAB_IDS };
    }

    // Verificar si tiene rol admin en user_roles
    const { data: roleRow } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", context.userId)
      .eq("role", "admin")
      .maybeSingle();

    if (!roleRow) {
      return { isSuperAdmin: false, allowedTabs: [] };
    }

    // Leer restricciones de integration_credentials
    const key = getAdminPermissionsStorageKey(context.userId);
    const { data: permRow } = await supabaseAdmin
      .from("integration_credentials")
      .select("value")
      .eq("name", key)
      .maybeSingle();

    if (!permRow?.value) {
      // Si no tiene restricciones guardadas pero es admin, acceso operativo por defecto (NUNCA super admin)
      return { isSuperAdmin: false, allowedTabs: ["tx", "recargas", "kyc", "soporte"] };
    }

    try {
      const parsed = JSON.parse(permRow.value) as Partial<AdminPermissionsConfig>;
      const allowed = Array.isArray(parsed.allowedTabs)
        ? (parsed.allowedTabs.filter((t) =>
            ALL_ADMIN_TAB_IDS.includes(t as AdminTabId),
          ) as AdminTabId[])
        : [];
      return {
        isSuperAdmin: false,
        allowedTabs: allowed,
        tenantId: parsed.tenantId,
        tenantSlug: parsed.tenantSlug,
        tenantName: parsed.tenantName,
        updatedAt: parsed.updatedAt,
        updatedBy: parsed.updatedBy,
      };
    } catch {
      return { isSuperAdmin: false, allowedTabs: ["tx", "recargas", "kyc", "soporte"] };
    }
  });

/**
 * Obtiene los roles verificados en servidor del usuario autenticado
 * (sin exponer integration_credentials al navegador).
 */
export const getMyServerRoles = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ roles: string[]; isSuperAgent: boolean }> => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const roleSet = new Set<string>();

    const email = String(context.claims?.email ?? "")
      .toLowerCase()
      .trim();
    if (
      MASTER_ADMIN_EMAILS.includes(email) ||
      MASTER_ADMIN_USER_IDS.includes(context.userId)
    ) {
      roleSet.add("admin");
    }

    try {
      const { data: roleRows } = await supabaseAdmin
        .from("user_roles")
        .select("role")
        .eq("user_id", context.userId);
      for (const r of roleRows ?? []) {
        if (r?.role) roleSet.add(String(r.role));
      }
    } catch {}

    let isSuperAgent = roleSet.has("super_agent");
    try {
      const { data: saCred } = await supabaseAdmin
        .from("integration_credentials")
        .select("value")
        .eq("name", `SUPER_AGENT_ROLE_${context.userId}`)
        .maybeSingle();
      if (saCred?.value === "true" || saCred?.value === "active") {
        isSuperAgent = true;
        roleSet.add("super_agent");
      }
    } catch {}

    return { roles: Array.from(roleSet), isSuperAgent };
  });

/**
 * Obtiene el mapa de permisos de todos los administradores.
 */
export const getAllAdminsPermissionsMap = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<Record<string, AdminPermissionsConfig>> => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) throw new Error("No autorizado");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: rows } = await supabaseAdmin
      .from("integration_credentials")
      .select("name, value")
      .like("name", "ADMIN_PERMISSIONS_%");

    const result: Record<string, AdminPermissionsConfig> = {};
    for (const r of rows ?? []) {
      const userId = r.name.replace("ADMIN_PERMISSIONS_", "");
      try {
        const parsed = JSON.parse(r.value);
        result[userId] = {
          isSuperAdmin: Boolean(parsed.isSuperAdmin),
          allowedTabs: Array.isArray(parsed.allowedTabs) ? parsed.allowedTabs : [],
          tenantId: parsed.tenantId,
          tenantSlug: parsed.tenantSlug,
          tenantName: parsed.tenantName,
          updatedAt: parsed.updatedAt,
          updatedBy: parsed.updatedBy,
        };
      } catch {
        result[userId] = { isSuperAdmin: true, allowedTabs: ALL_ADMIN_TAB_IDS };
      }
    }
    return result;
  });

export interface SetUserRoleAndPermissionsInput {
  targetUserId: string;
  role: "admin" | "super_agent" | "agent" | "client";
  isSuperAdmin?: boolean | undefined;
  allowedTabs?: AdminTabId[] | undefined;
  tenantId?: string | undefined;
  tenantSlug?: string | undefined;
  tenantName?: string | undefined;
}

/**
 * Guarda o modifica el rol de un usuario y sus permisos/restricciones si es admin.
 */
export const setUserRoleAndPermissions = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: SetUserRoleAndPermissionsInput) => input)
  .handler(async ({ data: input, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // Exclusivo para Super Administradores: solo el Super Admin puede asignar rol de Administrador o modificar administradores
    const callerEmail = String(context.claims?.email ?? "")
      .toLowerCase()
      .trim();
    let isCallerSuperAdmin =
      MASTER_ADMIN_EMAILS.includes(callerEmail) ||
      isMasterSuperAdmin({ id: context.userId, email: callerEmail });

    if (!isCallerSuperAdmin) {
      const { data: callerRole } = await supabaseAdmin
        .from("user_roles")
        .select("id")
        .eq("user_id", context.userId)
        .eq("role", "admin")
        .maybeSingle();

      if (callerRole) {
        const callerPermKey = getAdminPermissionsStorageKey(context.userId);
        const { data: callerPermRow } = await supabaseAdmin
          .from("integration_credentials")
          .select("value")
          .eq("name", callerPermKey)
          .maybeSingle();

        if (callerPermRow?.value) {
          try {
            const parsed = JSON.parse(callerPermRow.value);
            isCallerSuperAdmin = Boolean(parsed.isSuperAdmin);
          } catch {
            isCallerSuperAdmin = false;
          }
        }
      }
    }

    const { verifyIsAdmin } = await import("@/lib/admin.server");
    const isAdmin = await verifyIsAdmin(context);
    if (!isAdmin) {
      throw new Error("No tienes permisos para gestionar roles de usuarios.");
    }

    // Validar formato UUID de targetUserId y rol permitido
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(String(input.targetUserId || ""))) {
      throw new Error("ID de usuario objetivo inválido.");
    }
    if (!["admin", "super_agent", "agent", "client"].includes(input.role)) {
      throw new Error("Rol solicitado no válido.");
    }

    // 1. Proteger al Super Administrador: su cuenta no puede ser modificada por nadie
    if (isMasterSuperAdmin({ id: input.targetUserId })) {
      throw new Error("La cuenta del Super Administrador no puede ser modificada.");
    }

    // 2. Obtener las opciones permitidas del administrador que ejecuta la acción (caller)
    let callerAllowedTabs: AdminTabId[] = ALL_ADMIN_TAB_IDS;
    if (!isCallerSuperAdmin) {
      const callerPermKey = getAdminPermissionsStorageKey(context.userId);
      const { data: callerPermRow } = await supabaseAdmin
        .from("integration_credentials")
        .select("value")
        .eq("name", callerPermKey)
        .maybeSingle();

      if (callerPermRow?.value) {
        try {
          const parsed = JSON.parse(callerPermRow.value);
          callerAllowedTabs = Array.isArray(parsed.allowedTabs)
            ? (parsed.allowedTabs as AdminTabId[])
            : ["tx", "recargas", "kyc", "soporte", "redes"];
        } catch {
          callerAllowedTabs = ["tx", "recargas", "kyc", "soporte", "redes"];
        }
      } else {
        callerAllowedTabs = ["tx", "recargas", "kyc", "soporte", "redes"];
      }
    }

    // 3. Verificar si el usuario objetivo es Administrador y sus permisos previos
    const permKey = getAdminPermissionsStorageKey(input.targetUserId);
    const { data: targetAdminRole } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", input.targetUserId)
      .eq("role", "admin")
      .maybeSingle();

    const isTargetAdmin = Boolean(targetAdminRole);
    if (isTargetAdmin && !isCallerSuperAdmin) {
      throw new Error(
        "Solo el Super Administrador puede modificar o revocar permisos de otro Administrador.",
      );
    }
    let targetExistingTabs: AdminTabId[] = [];
    if (isTargetAdmin) {
      const { data: targetPermRow } = await supabaseAdmin
        .from("integration_credentials")
        .select("value")
        .eq("name", permKey)
        .maybeSingle();

      if (targetPermRow?.value) {
        try {
          const parsed = JSON.parse(targetPermRow.value);
          if (Array.isArray(parsed.allowedTabs)) {
            targetExistingTabs = parsed.allowedTabs as AdminTabId[];
          }
        } catch {}
      }
    }

    // 4. Delegación de permisos según la regla:
    // Los administradores pueden nombrar administradores con todos los accesos que poseen.
    // Los demás accesos solo pueden ser otorgados con la autorización del Super Administrador.
    let finalTabs: AdminTabId[] = [];
    if (input.role === "admin") {
      if (isCallerSuperAdmin) {
        finalTabs =
          input.allowedTabs && input.allowedTabs.length > 0
            ? input.allowedTabs
            : ALL_ADMIN_TAB_IDS;
      } else {
        // Administrador normal delegando:
        // Si no especificó pestañas, hereda todas las que el caller tiene
        const requested =
          input.allowedTabs && input.allowedTabs.length > 0
            ? input.allowedTabs
            : callerAllowedTabs;

        // Comprobar si intenta otorgar módulos que NO tiene y que el usuario objetivo tampoco tenía por Super Admin
        const unauthorizedExtra = requested.filter(
          (t) => !callerAllowedTabs.includes(t) && !targetExistingTabs.includes(t),
        );
        if (unauthorizedExtra.length > 0) {
          throw new Error(
            "No tienes autorización para conceder estos accesos adicionales. Solo el Super Administrador puede otorgarlos.",
          );
        }

        // Pestañas permitidas dentro de las que tiene el caller + pestañas previas del Super Admin
        const allowedWithinCaller = requested.filter((t) => callerAllowedTabs.includes(t));
        const preservedSuperAdminTabs = targetExistingTabs.filter(
          (t) => !callerAllowedTabs.includes(t),
        );
        finalTabs = Array.from(new Set([...allowedWithinCaller, ...preservedSuperAdminTabs]));
      }
    }

    const now = new Date().toISOString();

    // 1. Manejo del rol en user_roles e integration_credentials
    const superAgentRoleKey = `SUPER_AGENT_ROLE_${input.targetUserId}`;

    if (input.role === "client") {
      // Limpiar roles de staff y asegurar rol client
      await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("user_id", input.targetUserId);

      await supabaseAdmin.from("user_roles").insert({
        user_id: input.targetUserId,
        role: "client" as any,
      });

      // Eliminar registros de permisos y de super agente
      await supabaseAdmin
        .from("integration_credentials")
        .delete()
        .in("name", [
          getAdminPermissionsStorageKey(input.targetUserId),
          superAgentRoleKey,
        ]);

      try {
        await supabaseAdmin.auth.admin.updateUserById(input.targetUserId, {
          app_metadata: { role: "client", is_super_agent: false },
        });
      } catch {}
    } else if (input.role === "agent" || input.role === "super_agent") {
      // Limpiar roles previos para evitar ambigüedades (ej. no mantener 'client')
      await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("user_id", input.targetUserId);

      // Asegurar rol 'agent' en user_roles (compatible con el enum app_role de PostgreSQL)
      await supabaseAdmin.from("user_roles").insert({
        user_id: input.targetUserId,
        role: "agent" as any,
      });

      // Asegurar existencia de las 2 billeteras operativas para el agente
      try {
        const { data: exWallets } = await supabaseAdmin
          .from("wallets")
          .select("currency")
          .eq("user_id", input.targetUserId);

        const hasHtg = exWallets?.some((w) => w.currency === "HTG");
        const hasTopups = exWallets?.some((w) => w.currency === "HTG_RECARGAS");

        if (!hasHtg) {
          await supabaseAdmin.from("wallets").insert({
            user_id: input.targetUserId,
            currency: "HTG",
            balance: 0,
            status: "active",
          });
        }
        if (!hasTopups) {
          await supabaseAdmin.from("wallets").insert({
            user_id: input.targetUserId,
            currency: "HTG_RECARGAS",
            balance: 0,
            status: "active",
          });
        }
      } catch {}

      // Eliminar configuración de admin si tenía
      await supabaseAdmin
        .from("integration_credentials")
        .delete()
        .eq("name", getAdminPermissionsStorageKey(input.targetUserId));

      if (input.role === "super_agent") {
        // Guardar marca permanente de Super Agente en integration_credentials
        await supabaseAdmin.from("integration_credentials").upsert(
          {
            name: superAgentRoleKey,
            value: "true",
            updated_at: now,
            updated_by: context.userId,
          },
          { onConflict: "name" },
        );

        try {
          await supabaseAdmin.auth.admin.updateUserById(input.targetUserId, {
            app_metadata: { role: "super_agent", is_super_agent: true },
          });
        } catch {}
      } else {
        // Si se cambia a agente regular, remover marca de super agente
        await supabaseAdmin
          .from("integration_credentials")
          .delete()
          .eq("name", superAgentRoleKey);

        try {
          await supabaseAdmin.auth.admin.updateUserById(input.targetUserId, {
            app_metadata: { role: "agent", is_super_agent: false },
          });
        } catch {}
      }
    } else if (input.role === "admin") {
      // Limpiar roles previos y asegurar rol admin
      await supabaseAdmin
        .from("user_roles")
        .delete()
        .eq("user_id", input.targetUserId);

      await supabaseAdmin.from("user_roles").insert({
        user_id: input.targetUserId,
        role: "admin" as any,
      });

      await supabaseAdmin
        .from("integration_credentials")
        .delete()
        .eq("name", superAgentRoleKey);

      try {
        await supabaseAdmin.auth.admin.updateUserById(input.targetUserId, {
          app_metadata: { role: "admin", is_super_agent: false },
        });
      } catch {}

      // 2. Guardar permisos en integration_credentials
      // Solo existe UNA cuenta Super Admin maestra en el sistema
      const permKey = getAdminPermissionsStorageKey(input.targetUserId);
      const isTargetMaster = isMasterSuperAdmin({ id: input.targetUserId });
      const isSuper = isTargetMaster;
      const tabs = isSuper ? ALL_ADMIN_TAB_IDS : finalTabs;

      const permConfig: AdminPermissionsConfig = {
        isSuperAdmin: isSuper,
        allowedTabs: tabs,
        tenantId:
          input.tenantId?.trim() && input.tenantId !== "global" ? input.tenantId.trim() : undefined,
        tenantSlug:
          input.tenantSlug?.trim() && input.tenantSlug !== "global"
            ? input.tenantSlug.trim()
            : undefined,
        tenantName: input.tenantName?.trim() ? input.tenantName.trim() : undefined,
        updatedAt: now,
        updatedBy: context.userId,
      };

      await supabaseAdmin.from("integration_credentials").upsert(
        {
          name: permKey,
          value: JSON.stringify(permConfig),
          updated_at: now,
          updated_by: context.userId,
        },
        { onConflict: "name" },
      );

      // 3. Asociar tenant_id en profiles para consistencia multiempresa
      try {
        const assignedTenantId =
          input.tenantId && input.tenantId !== "global" && input.tenantId !== "default"
            ? input.tenantId
            : null;
        await (supabaseAdmin as any)
          .from("profiles")
          .update({ tenant_id: assignedTenantId })
          .eq("id", input.targetUserId);
      } catch {
        // ignore
      }
    }

    try {
      const { logAndAlertSecurityEvent } = await import("@/lib/security.server");
      await logAndAlertSecurityEvent({
        eventType: "unauthorized_action",
        severity: input.role === "admin" ? "critical" : "info",
        userId: context.userId,
        detail: {
          action: "role_or_permissions_changed",
          targetUserId: input.targetUserId,
          newRole: input.role,
          changedBy: context.userId,
        },
      });
    } catch {}

    return { ok: true };
  });

export interface AdminUserListItem {
  id: string;
  email: string | null;
  full_name: string;
  phone: string | null;
  country: string;
  language: string;
  kyc_status: string;
  created_at?: string;
  roles: string[];
  balanceHTG: number;
  balanceCurrency?: string;
  currency?: string;
  balanceTopupsHTG?: number;
  parentSuperAgentId?: string | null;
  parentSuperAgentName?: string | null;
}

/**
 * Retorna todos los usuarios registrados para el panel de administración y Super Admin.
 */
export const getAdminUsersList = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ users: AdminUserListItem[] }> => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    if (!(await verifyIsAdmin(context))) {
      throw new Error("No autorizado");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1. Obtener lista completa de usuarios directamente desde auth.users (Supabase Admin)
    let authUsers: any[] = [];
    try {
      const { data: authData, error: authErr } = await supabaseAdmin.auth.admin.listUsers({
        perPage: 1000,
      });
      if (!authErr && authData?.users) {
        authUsers = authData.users;
      }
    } catch (e) {
      console.warn("[getAdminUsersList] auth.admin.listUsers failed:", e);
    }

    // 2. Obtener datos complementarios de profiles, user_roles y wallets (con tolerancia a fallos)
    let pRows: any[] = [];
    let rRows: any[] = [];
    let wRows: any[] = [];

    try {
      const { data } = await supabaseAdmin.from("profiles").select("*");
      if (data) pRows = data;
    } catch (e) {
      console.warn("[getAdminUsersList] profiles fetch failed:", e);
    }

    try {
      const { data } = await supabaseAdmin.from("user_roles").select("*");
      if (data) rRows = data;
    } catch (e) {
      console.warn("[getAdminUsersList] user_roles fetch failed:", e);
    }

    // Puesta a cero de todas las billeteras solicitada por el administrador (una sola vez automático)
    try {
      const { data: flag } = await supabaseAdmin
        .from("integration_credentials")
        .select("value")
        .eq("name", "WALLETS_RESET_ZERO_20261121")
        .maybeSingle();

      if (!flag) {
        await supabaseAdmin
          .from("wallets")
          .update({ balance: 0, updated_at: new Date().toISOString() })
          .neq("balance", 0);

        await supabaseAdmin
          .from("integration_credentials")
          .delete()
          .in("name", ["BAZIK_LAST_SYNCED_BALANCE", "BAZIK_LAST_SYNCED_AT"]);

        await supabaseAdmin.from("integration_credentials").insert({
          name: "WALLETS_RESET_ZERO_20261121",
          value: new Date().toISOString(),
        });
      }
    } catch (e) {
      console.warn("[getAdminUsersList] reset wallets flag error:", e);
    }

    try {
      const { fetchAllMergedWallets } = await import("@/lib/wallet-storage.server");
      const merged = await fetchAllMergedWallets(supabaseAdmin);
      wRows = merged.map((w) => ({
        user_id: w.user_id,
        currency: w.currency,
        balance: w.balance,
      }));
    } catch (e) {
      console.warn("[getAdminUsersList] merged wallets fetch failed:", e);
      try {
        const { data } = await supabaseAdmin.from("wallets").select("user_id, currency, balance");
        if (data) wRows = data;
      } catch {}
    }

    let superAgentIds = new Set<string>();
    try {
      const { data: saRows } = await supabaseAdmin
        .from("integration_credentials")
        .select("name, value")
        .like("name", "SUPER_AGENT_ROLE_%");
      if (saRows) {
        superAgentIds = new Set(
          saRows
            .filter((r) => r.value === "true" || r.value === "active")
            .map((r) => r.name.replace("SUPER_AGENT_ROLE_", "")),
        );
      }
    } catch (e) {
      console.warn("[getAdminUsersList] super_agent roles fetch failed:", e);
    }

    const parentMap = new Map<string, { superAgentId: string; superAgentName: string }>();
    try {
      const { data: parentRows } = await supabaseAdmin
        .from("integration_credentials")
        .select("name, value")
        .like("name", "AGENT_PARENT_SUPER_AGENT_%");
      if (parentRows) {
        for (const r of parentRows) {
          const agentId = r.name.replace("AGENT_PARENT_SUPER_AGENT_", "");
          try {
            const parsed = JSON.parse(r.value);
            if (parsed?.superAgentId) {
              parentMap.set(agentId, {
                superAgentId: parsed.superAgentId,
                superAgentName: parsed.superAgentName || "Super Agente",
              });
            }
          } catch {}
        }
      }
    } catch (e) {
      console.warn("[getAdminUsersList] parent agent fetch failed:", e);
    }

    const usersMap = new Map<string, AdminUserListItem>();

    // 3. Procesar todos los usuarios de auth.users como fuente primaria
    for (const u of authUsers) {
      if (!u.id) continue;
      const email = String(u.email || "")
        .toLowerCase()
        .trim();
      const p = pRows.find((row) => row.id === u.id);
      const userRoles = rRows.filter((r) => r.user_id === u.id).map((r) => r.role);
      const userWallets = wRows.filter((w) => w.user_id === u.id);

      const userPhone = p?.phone || (u.user_metadata as any)?.phone || u.phone;
      const userCountry = p?.country || (u.user_metadata as any)?.country || "HT";
      const { getCurrencyFromPhone } = await import("@/lib/phone");
      const targetCurrency = getCurrencyFromPhone(userPhone, userCountry);

      const nationalWallet = userWallets.find((w) => w.currency === targetCurrency);
      const opsBalance = nationalWallet ? Number(nationalWallet.balance) : 0;
      const opsCurrency = targetCurrency;
      const topupKey = `${targetCurrency}_RECARGAS`;
      const topupW =
        userWallets.find((w) => w.currency === topupKey) ||
        userWallets.find((w) => w.currency === "HTG_RECARGAS");
      const topupBal = topupW ? Number(topupW.balance) : 0;

      // Asegurar que administradores principales siempre tengan rol 'admin'
      const finalRoles = [...userRoles];
      const isMaster = isMasterSuperAdmin({ id: u.id, email, phone: u.phone || p?.phone });
      if (isMaster && !finalRoles.includes("admin")) {
        finalRoles.unshift("admin");
      }

      // Detectar si tiene rol super_agent (solo desde fuentes autorizadas en servidor, nunca user_metadata)
      const appMeta = (u.app_metadata ?? {}) as Record<string, any>;
      const isSuperAgent =
        superAgentIds.has(u.id) ||
        appMeta["is_super_agent"] === true ||
        appMeta["role"] === "super_agent";

      if (isSuperAgent && !finalRoles.includes("super_agent")) {
        finalRoles.push("super_agent");
      }

      const parentInfo = parentMap.get(u.id);
      if (
        (parentInfo || appMeta["role"] === "agent") &&
        !finalRoles.includes("agent") &&
        !finalRoles.includes("super_agent") &&
        !finalRoles.includes("admin")
      ) {
        finalRoles.push("agent");
      }

      // Si tiene rol de admin o agente/super agente, remover 'client' para evitar conflicto
      if (finalRoles.some((r) => r === "admin" || r === "agent" || r === "super_agent")) {
        const withoutClient = finalRoles.filter((r) => r !== "client");
        finalRoles.length = 0;
        finalRoles.push(...withoutClient);
      }

      usersMap.set(u.id, {
        id: u.id,
        email: u.email || null,
        full_name:
          p?.full_name ||
          (u.user_metadata as any)?.full_name ||
          (u.email ? u.email.split("@")[0] : "") ||
          "Usuario",
        phone: p?.phone || (u.user_metadata as any)?.phone || u.phone || null,
        country: p?.country || (u.user_metadata as any)?.country || "HT",
        language: p?.language || "es",
        kyc_status: p?.kyc_status || (isMaster ? "approved" : "none"),
        created_at: p?.created_at || u.created_at,
        roles: finalRoles.length > 0 ? finalRoles : ["client"],
        balanceHTG: Number(opsBalance),
        balanceCurrency: opsCurrency,
        currency: opsCurrency,
        balanceTopupsHTG: Number(topupBal),
        parentSuperAgentId: parentInfo?.superAgentId || null,
        parentSuperAgentName: parentInfo?.superAgentName || null,
      });
    }

    // 4. Si hay profiles que no estaban en authUsers (o si listUsers no estaba disponible)
    for (const p of pRows) {
      if (!usersMap.has(p.id)) {
        const userRoles = rRows.filter((r) => r.user_id === p.id).map((r) => r.role);
        if (superAgentIds.has(p.id) && !userRoles.includes("super_agent")) {
          userRoles.push("super_agent");
        }
        const userWallets = wRows.filter((w) => w.user_id === p.id);
        const { getCurrencyFromPhone } = await import("@/lib/phone");
        const targetCurrency = getCurrencyFromPhone(p.phone, p.country);
        const nationalWallet = userWallets.find((w) => w.currency === targetCurrency);
        const opsBalance = nationalWallet ? Number(nationalWallet.balance) : 0;
        const opsCurrency = targetCurrency;
        const topupKey = `${targetCurrency}_RECARGAS`;
      const topupW =
        userWallets.find((w) => w.currency === topupKey) ||
        userWallets.find((w) => w.currency === "HTG_RECARGAS");
      const topupBal = topupW ? Number(topupW.balance) : 0;

        const parentInfo = parentMap.get(p.id);

        usersMap.set(p.id, {
          id: p.id,
          email: (p as any).email || null,
          full_name: p.full_name || "Usuario",
          phone: p.phone || null,
          country: p.country || "HT",
          language: p.language || "es",
          kyc_status: p.kyc_status || "none",
          created_at: p.created_at,
          roles: userRoles.length > 0 ? userRoles : ["client"],
          balanceHTG: Number(opsBalance),
          balanceCurrency: opsCurrency,
          currency: opsCurrency,
          balanceTopupsHTG: Number(topupBal),
          parentSuperAgentId: parentInfo?.superAgentId || null,
          parentSuperAgentName: parentInfo?.superAgentName || null,
        });
      }
    }

    // 5. Intentar RPC admin_get_all_users si por alguna razón no tenemos usuarios todavía
    if (usersMap.size === 0) {
      try {
        const { data: rpcUsers } = await (supabaseAdmin as any).rpc("admin_get_all_users");
        if (Array.isArray(rpcUsers) && rpcUsers.length > 0) {
          for (const u of rpcUsers) {
            usersMap.set(u.id, {
              id: u.id,
              email: u.email || null,
              full_name: u.full_name || "",
              phone: u.phone || null,
              country: u.country || "HT",
              language: u.language || "es",
              kyc_status: u.kyc_status || "none",
              created_at: u.created_at,
              roles: Array.isArray(u.roles) ? u.roles : ["client"],
              balanceHTG: Number(u.balance_htg || 0),
            });
          }
        }
      } catch (err) {
        console.warn("Could not fetch user list via rpc:", err);
      }
    }

    const callerIsMaster = isMasterSuperAdmin({ id: context.userId });
    let list = Array.from(usersMap.values());
    if (!callerIsMaster) {
      // Excluir la cuenta del Super Admin para que otros administradores no tengan acceso a ella
      list = list.filter((u) => !isMasterSuperAdmin({ id: u.id, email: u.email, phone: u.phone }));
    }

    return {
      users: list,
    };
  });

/**
 * Permite al Super Administrador establecer o resetear la contraseña de cualquier usuario
 * y confirmar su email inmediatamente.
 */
export const adminSetUserPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((data: { userId: string; newPassword: string }) => data)
  .handler(async ({ data, context }) => {
    const { verifyIsAdmin } = await import("@/lib/admin.server");
    const isAdmin = await verifyIsAdmin(context);
    if (!isAdmin) {
      throw new Error("No autorizado para cambiar contraseñas de usuarios.");
    }

    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!uuidRe.test(String(data.userId || ""))) {
      throw new Error("ID de usuario inválido.");
    }

    if (isMasterSuperAdmin({ id: data.userId }) && !isMasterSuperAdmin({ id: context.userId })) {
      throw new Error("No tienes permisos para modificar la contraseña del Super Administrador.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: targetAdminRow } = await supabaseAdmin
      .from("user_roles")
      .select("id")
      .eq("user_id", data.userId)
      .eq("role", "admin")
      .maybeSingle();

    if (targetAdminRow && !isMasterSuperAdmin({ id: context.userId })) {
      throw new Error(
        "Solo el Super Administrador puede restablecer la contraseña de otro Administrador.",
      );
    }

    if (!data.newPassword || data.newPassword.length < 10) {
      throw new Error("La contraseña debe tener al menos 10 caracteres.");
    }

    const { error } = await supabaseAdmin.auth.admin.updateUserById(data.userId, {
      password: data.newPassword,
      email_confirm: true,
    });

    if (error) {
      console.error("[adminSetUserPassword error]", error);
      throw new Error(error.message || "Error al actualizar contraseña.");
    }

    try {
      const { logAndAlertSecurityEvent } = await import("@/lib/security.server");
      await logAndAlertSecurityEvent({
        eventType: "unauthorized_action",
        severity: "warning",
        userId: context.userId,
        detail: {
          action: "admin_password_reset",
          targetUserId: data.userId,
          by: context.userId,
        },
      });
    } catch {}

    return { ok: true };
  });

/**
 * Pone a cero (0.00 HTG) todas las billeteras del sistema y elimina registros de sincronización previa.
 * Autorizado exclusivamente para el Super Administrador maestro.
 */
export const adminZeroAllWallets = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const email = String(context.claims?.email ?? "").toLowerCase().trim();
    if (!isMasterSuperAdmin({ id: context.userId, email })) {
      throw new Error("Solo el Super Administrador maestro puede restablecer todas las billeteras.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

    // 1. Poner a 0 todas las billeteras en la base de datos
    const { error: updErr } = await supabaseAdmin
      .from("wallets")
      .update({ balance: 0, updated_at: new Date().toISOString() })
      .neq("balance", 0);

    if (updErr) {
      console.warn("[adminZeroAllWallets] update error:", updErr);
    }

    // 2. Limpiar registros de sincronización previa de Bazik
    await supabaseAdmin
      .from("integration_credentials")
      .delete()
      .in("name", ["BAZIK_LAST_SYNCED_BALANCE", "BAZIK_LAST_SYNCED_AT"]);

    // 3. Dejar asentada la marca de puesta a cero
    await supabaseAdmin
      .from("integration_credentials")
      .upsert({
        name: "WALLETS_RESET_ZERO_20261121",
        value: new Date().toISOString(),
      });

    return { ok: true, message: "Todas las billeteras han sido puestas a 0.00 HTG correctamente." };
  });
