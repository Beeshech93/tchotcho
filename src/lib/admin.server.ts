// Verificación de roles en el servidor. El userId ya viene validado por
// requireSupabaseAuth. Consultamos user_roles sin pasar valores fuera del enum
// app_role (admin, agent, client) y también verificamos marcadores de Super Agente
// / agente subordinado en integration_credentials.

type Ctx = { supabase: any; userId: string; claims?: any };

const MASTER_ADMIN_EMAIL = "charlesagency4@gmail.com";
const MASTER_ADMIN_ID = "cca63804-b4c1-4221-bbd3-82258545f228";

async function getUserRoleSet(context: Ctx): Promise<Set<string>> {
  const roleSet = new Set<string>();
  if (!context?.userId) return roleSet;
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data, error } = await supabaseAdmin
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    if (error) {
      console.error("Error consultando user_roles:", error);
    } else {
      for (const row of data ?? []) {
        if (row?.role) roleSet.add(String(row.role));
      }
    }
  } catch (e) {
    console.error("No se pudo verificar el rol", e);
  }
  return roleSet;
}

export async function verifyIsSuperAdmin(context: Ctx): Promise<boolean> {
  if (!context?.userId) return false;
  const email = String(context.claims?.email ?? "")
    .toLowerCase()
    .trim();
  return email === MASTER_ADMIN_EMAIL || context.userId === MASTER_ADMIN_ID;
}

export async function verifyIsAdmin(context: Ctx): Promise<boolean> {
  if (!context?.userId) return false;
  const email = String(context.claims?.email ?? "")
    .toLowerCase()
    .trim();
  if (email === MASTER_ADMIN_EMAIL || context.userId === MASTER_ADMIN_ID) {
    return true;
  }
  const roles = await getUserRoleSet(context);
  return roles.has("admin") || roles.has("super_admin");
}

export async function verifyIsStaff(context: Ctx): Promise<boolean> {
  if (!context?.userId) return false;
  const email = String(context.claims?.email ?? "")
    .toLowerCase()
    .trim();
  if (email === MASTER_ADMIN_EMAIL || context.userId === MASTER_ADMIN_ID) {
    return true;
  }

  const roles = await getUserRoleSet(context);
  if (
    roles.has("admin") ||
    roles.has("super_admin") ||
    roles.has("agent") ||
    roles.has("super_agent")
  ) {
    return true;
  }

  // Verificar marcadores de Super Agente / Agente subordinado en integration_credentials
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: creds } = await supabaseAdmin
      .from("integration_credentials")
      .select("name, value")
      .in("name", [
        `SUPER_AGENT_ROLE_${context.userId}`,
        `AGENT_PARENT_SUPER_AGENT_${context.userId}`,
      ]);

    if (creds && creds.length > 0) {
      for (const c of creds) {
        if (
          c.name === `SUPER_AGENT_ROLE_${context.userId}` &&
          (c.value === "true" || c.value === "active")
        ) {
          return true;
        }
        if (c.name === `AGENT_PARENT_SUPER_AGENT_${context.userId}` && c.value) {
          return true;
        }
      }
    }

    // Solo confiamos en app_metadata (firmado y no editable por el cliente),
    // nunca en user_metadata editable desde el navegador.
    const { data: authData } = await supabaseAdmin.auth.admin.getUserById(context.userId);
    const appMeta = (authData?.user?.app_metadata ?? {}) as Record<string, any>;
    if (
      appMeta["role"] === "agent" ||
      appMeta["role"] === "super_agent" ||
      appMeta["role"] === "admin" ||
      appMeta["is_super_agent"] === true
    ) {
      return true;
    }
  } catch (e) {
    console.warn("[verifyIsStaff] fallback check failed:", e);
  }

  return false;
}
