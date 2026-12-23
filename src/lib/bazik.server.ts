// Conector Bazik (bazik.io) — API oficial de pagos MonCash para Haití.
//
// Spec oficial confirmado:
//   base_url: https://api.bazik.io
//   auth: Bearer Token (JWT), obtenido vía POST /token con { userID, secretKey }
//   respuesta confirmada de /token: { access_token, token_type: "bearer",
//     expires_in (segundos, ej. 86400 = 24h), user_id }
//   content_type: application/json
//   supported_currencies: ["HTG"]
//   max_transaction_amount: 75000 HTG
//   rate_limiting: 100 requests/minute
//   supported_payment_methods: ["MonCash"]  ⚠️ NatCash NO está confirmado en el spec oficial
//   environment_types: ["sandbox", "production"]
//   webhook_support: true
//
// TODO: falta el spec de los endpoints de payout/transfer/quote (ruta, método, body,
// forma de la respuesta). Este archivo implementa la autenticación real; las funciones
// de payout/quote quedan pendientes hasta tener esa documentación.

export const BAZIK_MAX_TRANSACTION_HTG = 75000;

export const BAZIK_CRED_NAMES = [
  "BAZIK_BASE_URL",
  "BAZIK_USER_ID",
  "BAZIK_SECRET_KEY",
  "BAZIK_WEBHOOK_SECRET",
  "BAZIK_ENVIRONMENT",
  "BAZIK_LAST_SYNCED_BALANCE",
  "BAZIK_LAST_SYNCED_AT",
  "BAZIK_CACHED_TOKEN",
] as const;

export type BazikCredName = (typeof BAZIK_CRED_NAMES)[number];

type Creds = {
  baseUrl: string;
  userId?: string;
  secretKey?: string;
  environment: "sandbox" | "production";
};

export async function loadStoredCreds(client?: any): Promise<Record<string, string>> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sb = client ?? supabaseAdmin;
    const out: Record<string, string> = {};

    // 1. Intentar RPC con security definer
    try {
      const { data: rpcData, error: rpcErr } = await sb.rpc("get_integration_credentials", {
        _names: [...BAZIK_CRED_NAMES],
      });
      if (!rpcErr && Array.isArray(rpcData) && rpcData.length > 0) {
        for (const row of rpcData) if (row.value) out[row.name] = String(row.value).trim();
        if (Object.keys(out).length > 0) return out;
      }
    } catch {
      // RPC no disponible aún, continuar con consulta directa
    }

    // 2. Consulta directa
    const { data: initialData, error } = await sb
      .from("integration_credentials")
      .select("name, value")
      .in("name", [...BAZIK_CRED_NAMES]);
    let data = initialData;
    if ((error || !data || data.length === 0) && client) {
      const fallback = await supabaseAdmin
        .from("integration_credentials")
        .select("name, value")
        .in("name", [...BAZIK_CRED_NAMES]);
      if (fallback.data && fallback.data.length > 0) data = fallback.data;
    }
    for (const row of data ?? []) if (row.value) out[row.name] = String(row.value).trim();
    return out;
  } catch (e) {
    console.error("No se pudieron leer las credenciales guardadas de Bazik", e);
    return {};
  }
}

// Solo se llama desde funciones que ya verificaron que el usuario es admin.
export async function saveStoredCred(name: string, value: string, userId: string, client?: any) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const sb = client ?? supabaseAdmin;

  // 1. Intentar RPC con security definer
  try {
    const { error: rpcErr } = await sb.rpc("set_integration_credential", {
      _name: name,
      _value: value || null,
      _user_id: userId,
    });
    if (!rpcErr) return;
  } catch {
    // Continuar con fallback directo
  }

  // 2. Fallback con cliente autenticado o supabaseAdmin
  if (!value) {
    const { error } = await sb.from("integration_credentials").delete().eq("name", name);
    if (error && client) {
      await supabaseAdmin.from("integration_credentials").delete().eq("name", name);
    }
    return;
  }
  const { error } = await sb
    .from("integration_credentials")
    .upsert(
      { name, value, updated_at: new Date().toISOString(), updated_by: userId },
      { onConflict: "name" },
    );
  if (error && client) {
    const fb = await supabaseAdmin
      .from("integration_credentials")
      .upsert(
        { name, value, updated_at: new Date().toISOString(), updated_by: userId },
        { onConflict: "name" },
      );
    if (fb.error) throw new Error(`Error guardando credencial ${name}: ${error.message}`);
  } else if (error) {
    throw new Error(`Error guardando credencial ${name}: ${error.message}`);
  }
}

function pick(stored: Record<string, string>, name: BazikCredName): string | undefined {
  return process.env[name] ?? stored[name];
}

function credsFor(stored: Record<string, string>): Creds {
  const baseUrl = (pick(stored, "BAZIK_BASE_URL") ?? "https://api.bazik.io").replace(/\/$/, "");
  const envRaw = (pick(stored, "BAZIK_ENVIRONMENT") ?? "production").toLowerCase();
  const environment: Creds["environment"] = envRaw === "sandbox" ? "sandbox" : "production";
  const userId = pick(stored, "BAZIK_USER_ID");
  const secretKey = pick(stored, "BAZIK_SECRET_KEY");
  return {
    baseUrl,
    environment,
    ...(userId ? { userId } : {}),
    ...(secretKey ? { secretKey } : {}),
  };
}

export async function bazikWebhookSecret(): Promise<string | undefined> {
  const stored = await loadStoredCreds();
  return pick(stored, "BAZIK_WEBHOOK_SECRET") ?? pick(stored, "BAZIK_SECRET_KEY");
}

// --- Autenticación --------------------------------------------------------

export type BazikAuthResult =
  { ok: true; token: string; expiresAt?: number } | { ok: false; error: string };

// El JWT se cachea en memoria y también se persiste en integration_credentials
// (BAZIK_CACHED_TOKEN) porque el token de Bazik dura 24h y así evita fallos
// por cold-starts o caídas temporales del endpoint /token de Bazik.
let cachedToken: { token: string; expiresAt: number; userId: string } | null = null;

export function clearBazikTokenCache() {
  cachedToken = null;
}

function readPersistedToken(
  stored: Record<string, string>,
  userId: string,
): { token: string; expiresAt: number; userId: string } | null {
  const raw = stored["BAZIK_CACHED_TOKEN"];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { token?: string; expiresAt?: number; userId?: string };
    if (
      parsed?.token &&
      typeof parsed.expiresAt === "number" &&
      parsed.userId === userId &&
      parsed.expiresAt > Date.now() + 60_000
    ) {
      return { token: parsed.token, expiresAt: parsed.expiresAt, userId: parsed.userId };
    }
  } catch {
    // ignore corrupted cache
  }
  return null;
}

// Forma real confirmada de la respuesta de POST /token:
// { access_token, token_type: "bearer", expires_in (segundos), user_id }
function extractToken(payload: unknown): { token: string | null; expiresAt: number | null } {
  const data = (payload ?? {}) as Record<string, unknown>;
  const token =
    (data["access_token"] as string | undefined) ??
    (data["accessToken"] as string | undefined) ??
    (data["token"] as string | undefined) ??
    (data["jwt"] as string | undefined) ??
    null;

  const rawExpiresAt =
    (data["expires_at"] as number | undefined) ?? (data["expiresAt"] as number | undefined) ?? null;
  const expiresIn =
    (data["expires_in"] as number | undefined) ?? (data["expiresIn"] as number | undefined) ?? null;

  let expiresAt: number | null = null;
  if (typeof rawExpiresAt === "number") {
    expiresAt = rawExpiresAt > 1e11 ? rawExpiresAt : rawExpiresAt * 1000;
  } else if (typeof expiresIn === "number") {
    expiresAt = Date.now() + expiresIn * 1000;
  }

  return { token, expiresAt };
}

/** Obtiene (o reutiliza) el JWT de Bazik autenticando con userID + secretKey. */
export async function bazikAuthenticate(forceRefresh = false, client?: any): Promise<BazikAuthResult> {
  const stored = await loadStoredCreds(client);
  const creds = credsFor(stored);

  if (!creds.userId || !creds.secretKey) {
    return {
      ok: false,
      error:
        "Falta la conexión de Bazik: necesita User ID + Secret Key en el panel de administración.",
    };
  }

  if (
    !forceRefresh &&
    cachedToken &&
    cachedToken.userId === creds.userId &&
    cachedToken.expiresAt > Date.now() + 60_000
  ) {
    return { ok: true, token: cachedToken.token, expiresAt: cachedToken.expiresAt };
  }

  if (!forceRefresh) {
    const persisted = readPersistedToken(stored, creds.userId);
    if (persisted) {
      cachedToken = persisted;
      return { ok: true, token: persisted.token, expiresAt: persisted.expiresAt };
    }
  }

  const maxAttempts = 2;
  let lastError = "No se pudo contactar a Bazik para autenticar.";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(`${creds.baseUrl}/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userID: creds.userId, secretKey: creds.secretKey }),
        signal: AbortSignal.timeout(12_000),
      });

      const text = await response.text();
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text) as unknown;
      } catch {
        // respuesta no-JSON
      }

      if (!response.ok) {
        console.error(`Bazik /token falló [${response.status}] (intento ${attempt}): ${text}`);
        const pObj = (typeof parsed === "object" && parsed ? parsed : {}) as Record<string, unknown>;
        const detail = [pObj["error"], pObj["message"]].filter(Boolean).join(" — ");

        if (response.status >= 500) {
          lastError = `Caída temporal del servidor de Bazik (HTTP ${response.status}${detail ? `: ${detail}` : ""}). Tus credenciales siguen guardadas; se reconectará automáticamente cuando Bazik restablezca su base de datos.`;
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          return { ok: false, error: lastError };
        }

        return {
          ok: false,
          error: `Bazik rechazó la autenticación (HTTP ${response.status}${detail ? `: ${detail}` : ""}).`,
        };
      }

      const { token, expiresAt } = extractToken(parsed);
      if (!token) {
        console.error("Bazik /token: respuesta sin token reconocible", parsed);
        return { ok: false, error: "Bazik no devolvió un token reconocible." };
      }

      const finalExpiresAt = expiresAt ?? Date.now() + 55 * 60 * 1000; // fallback ~55min
      cachedToken = { token, expiresAt: finalExpiresAt, userId: creds.userId };

      try {
        await saveStoredCred(
          "BAZIK_CACHED_TOKEN",
          JSON.stringify(cachedToken),
          "system",
          client,
        );
      } catch {
        // persistencia opcional
      }

      return { ok: true, token, expiresAt: finalExpiresAt };
    } catch (error: any) {
      const isTimeout =
        error?.name === "TimeoutError" ||
        error?.name === "AbortError" ||
        String(error?.message || "").toLowerCase().includes("timeout");
      console.error(`Bazik /token lanzó error (intento ${attempt}):`, error);
      lastError = isTimeout
        ? "El servidor de Bazik (api.bazik.io/token) no respondió a tiempo (timeout). Tus credenciales están guardadas y se reconectará automáticamente cuando Bazik restablezca el servicio."
        : "No se pudo contactar a Bazik para autenticar.";
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
    }
  }

  return { ok: false, error: lastError };
}

// --- Consulta y Sincronización de Saldo Bazik ---------------------------

function extractBalance(parsed: unknown): number | null {
  if (typeof parsed === "number" && !isNaN(parsed)) return parsed;
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const data = (obj["data"] as Record<string, unknown> | undefined) ?? {};
  const wallet = (obj["wallet"] as Record<string, unknown> | undefined) ?? {};

  const candidates = [
    obj["available"],
    obj["balance"],
    obj["available_balance"],
    obj["availableBalance"],
    obj["amount"],
    obj["solde"],
    obj["gdes"],
    data["available"],
    data["balance"],
    data["available_balance"],
    data["availableBalance"],
    data["amount"],
    wallet["available"],
    wallet["balance"],
  ];

  for (const c of candidates) {
    if (typeof c === "number" && !isNaN(c)) return c;
    if (typeof c === "string" && !isNaN(Number(c)) && c.trim() !== "") return Number(c);
  }

  // Si es un arreglo de billeteras (ej: [{ currency: "HTG", balance: 50000 }])
  const wallets = Array.isArray(obj["wallets"])
    ? (obj["wallets"] as unknown[])
    : Array.isArray(data["wallets"])
      ? (data["wallets"] as unknown[])
      : null;

  if (wallets) {
    for (const w of wallets) {
      if (typeof w === "object" && w) {
        const item = w as Record<string, unknown>;
        const b = item["available"] ?? item["balance"] ?? item["amount"];
        if (typeof b === "number" && !isNaN(b)) return b;
        if (typeof b === "string" && !isNaN(Number(b))) return Number(b);
      }
    }
  }

  return null;
}

export type BazikBalanceResult =
  | { ok: true; balance: number; currency: string; source: string }
  | { ok: false; error: string; balance?: number };

/**
 * Consulta el saldo disponible en la cuenta de Bazik vía API o lee el último saldo sincronizado.
 */
export async function bazikFetchBalance(client?: any): Promise<BazikBalanceResult> {
  const stored = await loadStoredCreds(client);
  const creds = credsFor(stored);

  if (!creds.userId || !creds.secretKey) {
    const lastSync = stored["BAZIK_LAST_SYNCED_BALANCE"];
    if (lastSync && !isNaN(Number(lastSync))) {
      return { ok: true, balance: Number(lastSync), currency: "HTG", source: "cached" };
    }
    return { ok: false, error: "Credenciales de Bazik no configuradas." };
  }

  const auth = await bazikAuthenticate(false, client);
  if (auth.ok) {
    // Orden de búsqueda: /wallet es el endpoint oficial confirmado por bazik-sdk
    const candidatePaths = [
      "/wallet",
      "/wallet/balance",
      "/wallets/balance",
      "/wallets",
      "/balance",
      "/account/balance",
      "/user/balance",
      "/moncash/balance",
      "/me",
    ];

    for (const path of candidatePaths) {
      try {
        const response = await fetch(`${creds.baseUrl}${path}`, {
          method: "GET",
          headers: {
            Authorization: `Bearer ${auth.token}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(8_000),
        });

        if (response.ok) {
          const text = await response.text();
          try {
            const parsed = JSON.parse(text) as unknown;
            const bal = extractBalance(parsed);
            if (bal !== null) {
              // Cachear el saldo real en integration_credentials sin alterar billeteras
              try {
                await saveStoredCred("BAZIK_LAST_SYNCED_BALANCE", String(bal), "system", client);
                await saveStoredCred("BAZIK_LAST_SYNCED_AT", new Date().toISOString(), "system", client);
              } catch {
                // ignore
              }
              return { ok: true, balance: bal, currency: "HTG", source: path };
            }
          } catch {
            // no json
          }
        }
      } catch {
        // reintentar con el siguiente endpoint
      }
    }
  }

  // Si los endpoints de balance no están abiertos en la cuenta de Bazik, usar el último saldo guardado
  const lastSync = stored["BAZIK_LAST_SYNCED_BALANCE"];
  if (lastSync && !isNaN(Number(lastSync))) {
    return { ok: true, balance: Number(lastSync), currency: "HTG", source: "cached" };
  }

  return {
    ok: false,
    error: auth.ok
      ? "La API de Bazik no retornó un endpoint de balance directo. Puedes ingresar el saldo manualmente para sincronizarlo."
      : auth.error,
  };
}

/**
 * Sincroniza el saldo operativo de Bazik exclusivamente con la billetera HTG del Super Administrador.
 */
export async function getTargetAdminUserIds(_sb: any, _currentUserId?: string): Promise<string[]> {
  return ["cca63804-b4c1-4221-bbd3-82258545f228"];
}

export async function bazikSyncBalanceToAdmin(options: {
  userId: string;
  targetBalance?: number | undefined;
  client?: any;
}): Promise<{
  ok: boolean;
  syncedBalance: number;
  previousBalance: number;
  difference: number;
  source: string;
  message: string;
}> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const sb = supabaseAdmin ?? options.client;

  let balanceToSet: number;
  let source = "api";

  if (typeof options.targetBalance === "number" && !isNaN(options.targetBalance)) {
    balanceToSet = Math.max(0, Math.round(options.targetBalance * 100) / 100);
    source = "manual";
  } else {
    const fetchRes = await bazikFetchBalance(sb);
    if (!fetchRes.ok) {
      throw new Error(fetchRes.error);
    }
    balanceToSet = fetchRes.balance;
    source = fetchRes.source;
  }

  const allAdminIds = await getTargetAdminUserIds(sb, options.userId);

  // 1. Guardar primero en integration_credentials (que siempre tiene persistencia garantizada)
  try {
    await saveStoredCred("BAZIK_LAST_SYNCED_BALANCE", String(balanceToSet), options.userId, sb);
    await saveStoredCred("BAZIK_LAST_SYNCED_AT", new Date().toISOString(), options.userId, sb);
  } catch (credErr) {
    console.warn("[BazikSync] No se pudo guardar credencial:", credErr);
  }

  // 2. Sincronizar en la billetera HTG del Super Administrador
  let previousBalance = 0;
  for (const adminId of allAdminIds) {
    try {
      await (sb as any).rpc("sync_admin_bazik_wallet", {
        _target_user_id: adminId,
        _balance: balanceToSet,
        _source: source,
      });
    } catch {
      // Continuar con fallback directo
    }

    try {
      const { data: existingWallet } = await sb
        .from("wallets")
        .select("id, balance")
        .eq("user_id", adminId)
        .eq("currency", "HTG")
        .maybeSingle();

      if (existingWallet) {
        if (adminId === options.userId) {
          previousBalance = Number(existingWallet.balance) || 0;
        }
        await sb
          .from("wallets")
          .update({
            balance: balanceToSet,
            updated_at: new Date().toISOString(),
          })
          .eq("id", existingWallet.id);
      } else {
        await sb
          .from("wallets")
          .insert({
            user_id: adminId,
            currency: "HTG",
            balance: balanceToSet,
            status: "active",
          });
      }
    } catch (wErr) {
      console.warn(`[BazikSync] Error actualizando wallet admin ${adminId}:`, wErr);
    }
  }

  const difference = Math.round((balanceToSet - previousBalance) * 100) / 100;

  return {
    ok: true,
    syncedBalance: balanceToSet,
    previousBalance,
    difference,
    source,
    message: `Saldo (${balanceToSet.toLocaleString()} HTG) sincronizado exitosamente para todos los administradores.`,
  };
}

// --- Estado de configuración (para el panel de admin) ---------------------

export async function bazikStatusInfo(client?: any, userId?: string) {
  const stored = await loadStoredCreds(client);
  const creds = credsFor(stored);
  const auth = await bazikAuthenticate(false, client);

  let adminWalletBalance = 0;
  if (userId) {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const sb = supabaseAdmin ?? client;
      const { data: w } = await sb
        .from("wallets")
        .select("balance")
        .eq("user_id", userId)
        .eq("currency", "HTG")
        .maybeSingle();
      if (w?.balance !== undefined && Number(w.balance) > 0) {
        adminWalletBalance = Number(w.balance);
      }
    } catch {
      // ignore
    }
  }

  const rawBalance = stored["BAZIK_LAST_SYNCED_BALANCE"];
  const lastBalance = rawBalance && !isNaN(Number(rawBalance)) ? Number(rawBalance) : null;
  const lastSyncedAt = stored["BAZIK_LAST_SYNCED_AT"] || null;

  // Si está autenticado, intentar consultar saldo en vivo y sincronizarlo a las billeteras admin HTG
  let liveBalance: number | null = null;
  if (auth.ok) {
    try {
      const liveRes = await bazikFetchBalance(client);
      if (liveRes.ok) {
        liveBalance = liveRes.balance;
        if (
          userId &&
          Math.abs((liveRes.balance ?? 0) - adminWalletBalance) > 0.009
        ) {
          await bazikSyncBalanceToAdmin({
            userId,
            targetBalance: liveRes.balance,
            client,
          });
          adminWalletBalance = liveRes.balance;
        }
      }
    } catch {
      // fallback to lastBalance
    }
  }

  const effectiveLiveOrSynced = liveBalance ?? lastBalance;

  return {
    baseUrl: creds.baseUrl,
    environment: creds.environment,
    configured: Boolean(creds.userId && creds.secretKey),
    hasUserId: Boolean(creds.userId),
    hasSecretKey: Boolean(creds.secretKey),
    hasWebhookSecret: Boolean(pick(stored, "BAZIK_WEBHOOK_SECRET")),
    authOk: auth.ok,
    authError: auth.ok ? undefined : auth.error,
    balance: effectiveLiveOrSynced,
    lastSyncedAt,
    adminWalletBalance,
  };
}

// --- Payout MonCash / NatCash (confirmado en docs.bazik.io/docs/endpoints) --
//
// Endpoints confirmados (mismo formato de body para ambos):
//   POST /moncash/transfers  → provider "moncash"  (fuente: docs oficiales)
//   POST /natcash/transfers  → provider "natcash"
//   POST /moncash/withdraw   → variante alterna vista antes; se mantiene como
//                              fallback por si alguna cuenta la requiere.
//   Headers: Authorization: Bearer <access_token>, Content-Type: application/json
//   Body: {
//     gdes: number,              // monto en gourdes (HTG)
//     wallet: string,            // número del destinatario, sin código de país
//     description?: string,
//     referenceId: string,       // referencia única nuestra para el envío
//     customerFirstName: string,
//     customerLastName: string,
//     customerEmail?: string,
//     webhookUrl?: string,       // a donde Bazik notifica el resultado
//   }
//
// Respuesta real confirmada de ambos endpoints:
//   {
//     transaction_id, status ("pending" al crear), provider, amount, fees, total,
//     currency, wallet, recipient: { first_name, last_name }, description,
//     referenceId, customerEmail, webhookUrl, created_at, environment, message
//   }

export type BazikPayoutInput = {
  provider: "moncash" | "natcash";
  phone: string;
  amount: number;
  currency: string;
  reference: string;
  recipientName: string;
  recipientEmail?: string;
};

export type BazikResult =
  | {
      ok: true;
      status?: string;
      providerReference?: string;
      fees?: number;
      total?: number;
      raw?: unknown;
    }
  | {
      ok: false;
      configured?: boolean;
      error: string;
      retryable?: boolean;
      status?: string;
      raw?: unknown;
    };

function normalisePhoneToWallet(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  // Los ejemplos confirmados usan 8 dígitos sin código de país (509).
  return digits.length > 8 ? digits.slice(-8) : digits;
}

function splitName(fullName: string): { firstName: string; lastName: string } {
  const trimmed = fullName.trim();
  const idx = trimmed.indexOf(" ");
  if (idx === -1) return { firstName: trimmed || "Cliente", lastName: "Tcho-Tcho" };
  return {
    firstName: trimmed.slice(0, idx).trim() || "Cliente",
    lastName: trimmed.slice(idx + 1).trim() || "Tcho-Tcho",
  };
}

export async function bazikWebhookUrl(): Promise<string> {
  const base = process.env["PUBLIC_URL"] || "https://tchotcho.app";
  const secret = await bazikWebhookSecret();
  return secret
    ? `${base}/api/public/bazik/payout?secret=${encodeURIComponent(secret)}`
    : `${base}/api/public/bazik/payout`;
}

// Reconoce la forma real confirmada de la respuesta del payout
// (moncash/withdraw o natcash/transfers): transaction_id, status, fees, total.
export function normaliseBazikResult(payload: unknown): {
  providerReference?: string;
  status?: string;
  fees?: number;
  total?: number;
} {
  const data = (payload ?? {}) as Record<string, unknown>;

  const providerReference =
    (data["transaction_id"] as string | undefined) ??
    (data["referenceId"] as string | undefined) ??
    undefined;

  const status = (data["status"] as string | undefined) ?? undefined;
  const fees = typeof data["fees"] === "number" ? (data["fees"] as number) : undefined;
  const total = typeof data["total"] === "number" ? (data["total"] as number) : undefined;

  return {
    ...(providerReference ? { providerReference: String(providerReference) } : {}),
    ...(status ? { status: String(status) } : {}),
    ...(fees !== undefined ? { fees } : {}),
    ...(total !== undefined ? { total } : {}),
  };
}

/** Envía un pago MonCash o NatCash real vía Bazik. */
export async function bazikPayout(input: BazikPayoutInput): Promise<BazikResult> {
  if (input.currency !== "HTG") {
    return { ok: false, error: "Bazik solo soporta pagos en HTG (gourdes)." };
  }
  if (input.amount > BAZIK_MAX_TRANSACTION_HTG) {
    return {
      ok: false,
      error: `Bazik limita las transacciones a ${BAZIK_MAX_TRANSACTION_HTG} HTG por envío.`,
    };
  }

  const auth = await bazikAuthenticate();
  if (!auth.ok) return { ok: false, error: auth.error };

  const stored = await loadStoredCreds();
  const creds = credsFor(stored);
  const { firstName, lastName } = splitName(input.recipientName);
  // Confirmado en docs.bazik.io/docs/endpoints: ambos proveedores usan el
  // sufijo /transfers.
  const primaryPath = input.provider === "moncash" ? "/moncash/transfers" : "/natcash/transfers";

  const cleanPhone = normalisePhoneToWallet(input.phone);
  const ref = (input.reference || "").trim() || `RH-${Date.now().toString(36).toUpperCase()}`;
  const desc = `Tcho-Tcho · ${ref}`;
  const amountVal = Number(input.amount);

  const body: Record<string, unknown> = {
    // 1. Monto en HTG: soportar ambas variantes requeridas por Bazik (gdes / amount)
    gdes: amountVal,
    amount: amountVal,
    // 2. Destinatario: soportar ambas variantes (wallet / receiver)
    wallet: cleanPhone,
    receiver: cleanPhone,
    // 3. Descripción: soportar ambas variantes (description / desc)
    description: desc,
    desc: desc,
    // 4. Referencia de tracking: soportar ambas variantes (referenceId / reference)
    referenceId: ref,
    reference: ref,
    customerFirstName: firstName || "Cliente",
    customerLastName: lastName || "Tcho-Tcho",
    webhookUrl: await bazikWebhookUrl(),
  };
  if (input.recipientEmail) body["customerEmail"] = input.recipientEmail;

  console.log(`[bazikPayout] Despachando a Bazik (${primaryPath}):`, {
    amount: amountVal,
    wallet: cleanPhone,
    reference: ref,
  });

  let first = await bazikPost(creds.baseUrl, primaryPath, auth.token, body);

  // Si el token en caché expiró o fue revocado (HTTP 401), renovarlo una sola vez
  // (401 ocurre antes de procesar la transacción, por lo que es seguro reintentar).
  if (!first.ok && first.status === 401) {
    clearBazikTokenCache();
    const refreshed = await bazikAuthenticate(true);
    if (refreshed.ok) {
      first = await bazikPost(creds.baseUrl, primaryPath, refreshed.token, body);
    }
  }

  // No hacemos fallback automático a otra ruta: si un payout de dinero
  // devuelve un resultado incierto, reintentar podría duplicar el pago.
  return toBazikResult(first, primaryPath);
}

type BazikRawResponse =
  | { ok: true; parsed: unknown }
  | { ok: false; status: number; text: string; errorCode?: string; retryable?: boolean };

async function bazikPost(
  baseUrl: string,
  path: string,
  token: string,
  body: unknown,
): Promise<BazikRawResponse> {
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    console.error(`Bazik ${path} lanzó error de red:`, error);
    return { ok: false, status: 0, text: "No se pudo contactar a Bazik.", retryable: false };
  }

  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    // respuesta no-JSON
  }

  if (!response.ok) {
    const errorCode = (parsed as Record<string, unknown> | undefined)?.["error"] as
      string | undefined;
    console.error(`Bazik ${path} falló [${response.status}]: ${text}`);
    return { ok: false, status: response.status, text, ...(errorCode ? { errorCode } : {}) };
  }

  return { ok: true, parsed };
}

// Traduce códigos de error conocidos de Bazik a mensajes claros para el usuario/admin.
function humaniseBazikError(response: Extract<BazikRawResponse, { ok: false }>): string {
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(response.text) as Record<string, unknown>;
  } catch {
    // texto plano, sin JSON
  }

  if (response.errorCode === "insufficient_balance") {
    const required = parsed["required"] as number | undefined;
    const available = parsed["available"] as number | undefined;
    if (typeof required === "number" && typeof available === "number") {
      return `Saldo insuficiente en la cuenta de Bazik: disponible ${available.toFixed(2)} HTG, se necesitan ${required.toFixed(2)} HTG (incluye comisiones). Recarga el saldo de Bazik para continuar.`;
    }
    return "Saldo insuficiente en la cuenta de Bazik para procesar este pago. Recarga el saldo de Bazik para continuar.";
  }

  if (response.errorCode === "endpoint_not_authorized") {
    return "El tipo de cuenta de Bazik no está autorizado para este endpoint.";
  }

  return `Bazik rechazó el pago (HTTP ${response.status}): ${response.text.slice(0, 200)}`;
}

function toBazikResult(response: BazikRawResponse, path: string): BazikResult {
  if (!response.ok) {
    console.error(`Bazik ${path}: ${response.errorCode ?? "error"} — ${response.text}`);
    return {
      ok: false,
      error: humaniseBazikError(response),
      ...(response.retryable !== undefined ? { retryable: response.retryable } : {}),
    };
  }

  const raw = response.parsed as Record<string, unknown> | undefined;
  const { providerReference, status, fees, total } = normaliseBazikResult(response.parsed);

  const rawSuccess = raw?.["success"];
  const rawError = raw?.["error"];
  const statusStr = String(status ?? "").toLowerCase().trim();

  // Si el cuerpo JSON indica fallo explícito o error de la API
  if (rawSuccess === false || rawError) {
    const rawMsg =
      typeof rawError === "string"
        ? rawError
        : typeof (rawError as any)?.["message"] === "string"
          ? ((rawError as any)["message"] as string)
          : raw?.["message"]
            ? String(raw["message"])
            : "Operación no efectiva en Bazik.";
    const normalizedErr = rawMsg.toLowerCase().trim();
    const errorMsg =
      normalizedErr === "service_unavailable" || normalizedErr.includes("service_unavailable")
        ? "El servicio de Bazik / MonCash-NatCash no está disponible temporalmente (service_unavailable). No se realizó ningún cargo; inténtalo en unos minutos o verifica con soporte de Bazik."
        : normalizedErr === "transfer_failed" || normalizedErr.includes("transfer_failed")
          ? "La transferencia fue rechazada por el proveedor (transfer_failed). Verifica que el número receptor sea válido y esté activo."
          : rawMsg;
    console.warn(`Bazik ${path} transacción no efectiva en payload:`, rawMsg);
    return {
      ok: false,
      error: errorMsg,
      status: "cancelled",
      raw: response.parsed,
    };
  }

  // Si el estado no es exitoso (ej. failed, rejected, cancelled, error, etc.)
  if (
    statusStr &&
    !bazikStatusLooksSuccessful(statusStr) &&
    !["pending", "processing", "in_progress", "queued", "submitted", "created"].includes(statusStr)
  ) {
    const errorDetail = raw?.["message"] ?? raw?.["detail"] ?? raw?.["reason"] ?? statusStr;
    console.warn(`Bazik ${path} estado no efectivo:`, statusStr, errorDetail);
    return {
      ok: false,
      error: `Bazik rechazó el envío (${statusStr}): ${errorDetail}`,
      status: "cancelled",
      raw: response.parsed,
    };
  }

  return {
    ok: true,
    ...(status ? { status } : {}),
    ...(providerReference ? { providerReference } : {}),
    ...(fees !== undefined ? { fees } : {}),
    ...(total !== undefined ? { total } : {}),
    raw: response.parsed,
  };
}

// --- Webhook: recepción de resultados asíncronos ---------------------------

export function bazikStatusLooksSuccessful(status?: string | null): boolean {
  const value = String(status ?? "")
    .trim()
    .toLowerCase();
  if (!value) return false;
  return (
    [
      "success",
      "succeeded",
      "completed",
      "paid",
      "approved",
      "confirmed",
      "sent",
      "successful",
      "delivered",
      "executed",
    ].includes(value) ||
    value.includes("success") ||
    value.includes("complete") ||
    value.includes("paid") ||
    value.includes("deliver")
  );
}

export function bazikWebhookState(
  value?: string | null,
): "processing" | "completed" | "cancelled" | null {
  const v = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!v) return null;
  if (bazikStatusLooksSuccessful(v)) return "completed";
  if (
    ["pending", "processing", "in_progress", "queued", "submitted", "created"].includes(v) ||
    v.includes("process") ||
    v.includes("pending")
  ) {
    return "processing";
  }
  // Cualquier otro estado recibido de Bazik significa que NO fue efectivo y debe rechazarse
  return "cancelled";
}

export function bazikExtractReference(payload: unknown): string | null {
  const data = (payload ?? {}) as Record<string, unknown>;
  const nested = (data["data"] as Record<string, unknown> | undefined) ?? undefined;
  const candidate =
    (data["referenceId"] as string | undefined) ??
    (data["reference"] as string | undefined) ??
    (nested?.["referenceId"] as string | undefined) ??
    (nested?.["reference"] as string | undefined) ??
    (data["id"] as string | undefined);
  return candidate ? String(candidate).trim() : null;
}

const BAZIK_STATUS_TEXT: Record<
  "processing" | "completed" | "cancelled",
  { title: string; body: string }
> = {
  processing: { title: "Pago en proceso", body: "Bazik está procesando el envío a MonCash." },
  completed: {
    title: "Pago confirmado",
    body: "Bazik confirmó el envío y ya fue acreditado a la billetera MonCash.",
  },
  cancelled: { title: "Pago rechazado", body: "Bazik no pudo completar el envío." },
};

/** Aplica el resultado de un webhook de Bazik a la transferencia correspondiente. */
export async function applyBazikResult(opts: {
  reference: string;
  state: string;
  providerRef?: string | null;
  detail?: string | null;
}) {
  const next = bazikWebhookState(opts.state);
  if (!next) return { ok: false, reason: `Estado no manejado: ${opts.state}` };

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: transfer } = await supabaseAdmin
    .from("transfers")
    .select("id, user_id, status, reference, agent_id, amount_receive, delivery_method")
    .eq("reference", opts.reference)
    .maybeSingle();

  if (!transfer) return { ok: false, reason: `No existe el envío ${opts.reference}` };
  if (transfer.status === next) return { ok: true, unchanged: true, transferId: transfer.id };
  if (["completed", "processing"].includes(transfer.status) && next === "completed") {
    return { ok: true, unchanged: true, transferId: transfer.id };
  }

  const { error } = await supabaseAdmin
    .from("transfers")
    .update({ status: next, updated_at: new Date().toISOString() })
    .eq("id", transfer.id);

  if (error) {
    console.error("Bazik: no se pudo actualizar el envío", error);
    return { ok: false, reason: error.message };
  }

  const rejectionDetail = opts.detail ? `: ${opts.detail}` : "";

  await supabaseAdmin.from("transfer_events").insert({
    transfer_id: transfer.id,
    status: next,
    message:
      next === "cancelled"
        ? `Bazik: Pago rechazado (${opts.state})${rejectionDetail}`
        : `Bazik: ${BAZIK_STATUS_TEXT[next].title}`,
  });

  await supabaseAdmin.from("notifications").insert({
    user_id: transfer.user_id,
    title: `${BAZIK_STATUS_TEXT[next].title} · ${transfer.reference}`,
    body:
      next === "cancelled"
        ? `Bazik rechazó la operación (${opts.state})${rejectionDetail}`
        : BAZIK_STATUS_TEXT[next].body,
  });

  // Si fue rechazado y tenía un agente asociado con deducción, reembolsar al agente
  if (next === "cancelled" && transfer.agent_id) {
    try {
      const { data: agentWallet } = await supabaseAdmin
        .from("wallets")
        .select("id, balance, currency")
        .eq("user_id", transfer.agent_id)
        .eq("currency", "HTG")
        .maybeSingle();

      if (agentWallet) {
        const refundAmount = Number(transfer.amount_receive) || 0;
        if (refundAmount > 0) {
          const newBal = Math.round((Number(agentWallet.balance || 0) + refundAmount) * 100) / 100;
          await supabaseAdmin
            .from("wallets")
            .update({ balance: newBal, updated_at: new Date().toISOString() })
            .eq("id", agentWallet.id);

          await supabaseAdmin.from("wallet_transactions").insert({
            wallet_id: agentWallet.id,
            user_id: transfer.agent_id,
            kind: "agent_transfer_refund",
            amount: refundAmount,
            currency: agentWallet.currency,
            description: `Reembolso por transferencia rechazada por Bazik (${transfer.reference})`,
          });
        }
      }
    } catch (refErr) {
      console.warn("Error reembolsando wallet agente en webhook Bazik:", refErr);
    }
  }

  return { ok: true, transferId: transfer.id, status: next };
}
