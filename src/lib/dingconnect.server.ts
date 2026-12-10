// Conector DingConnect — recargas de saldo móvil (top-up) internacionales.
// Credenciales guardadas manualmente desde el panel de administración
// (o por variables de entorno del mismo nombre).

export const DING_CRED_NAMES = [
  "DINGCONNECT_BASE_URL",
  "DINGCONNECT_API_KEY",
  "DINGCONNECT_WEBHOOK_SECRET",
  "DINGCONNECT_LAST_SYNCED_BALANCE_USD",
  "DINGCONNECT_LAST_SYNCED_BALANCE_HTG",
  "DINGCONNECT_LAST_SYNCED_AT",
] as const;

export type DingCredName = (typeof DING_CRED_NAMES)[number];

const DEFAULT_BASE_URL = "https://api.dingconnect.com/api/V1";

export function sanitizeDingKey(val: string | undefined | null): string {
  if (!val) return "";
  return String(val)
    .replace(/^api[_-]?key:\s*/i, "")
    .replace(/^key:\s*/i, "")
    .replace(/^bearer\s+/i, "")
    .replace(/^["']/, "")
    .replace(/["']$/, "")
    .trim();
}

// Cache en memoria en caso de que la tabla integration_credentials en Supabase
// tenga restricciones RLS o falle el fetch. Se actualiza con saveDingCred.
const inMemoryCreds: Record<string, string> = {};

export async function loadDingCreds(client?: any): Promise<Record<string, string>> {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const sb = client ?? supabaseAdmin;
    const { data: initialData, error } = await sb
      .from("integration_credentials")
      .select("name, value")
      .in("name", [...DING_CRED_NAMES]);
    let data = initialData;
    if ((error || !data || data.length === 0) && client) {
      const fallback = await supabaseAdmin
        .from("integration_credentials")
        .select("name, value")
        .in("name", [...DING_CRED_NAMES]);
      if (fallback.data && fallback.data.length > 0) data = fallback.data;
    }
    const out: Record<string, string> = {};
    for (const row of data ?? []) if (row.value) out[row.name] = row.value;
    return out;
  } catch (e) {
    console.error("No se pudieron leer las credenciales de DingConnect", e);
    return {};
  }
}

export async function saveDingCred(name: string, rawValue: string, userId: string, client?: any) {
  let value = (rawValue ?? "").trim();
  if (name === "DINGCONNECT_API_KEY" || name === "DINGCONNECT_WEBHOOK_SECRET") {
    value = sanitizeDingKey(value);
  }

  // Siempre actualizar la cache en memoria primero
  if (value) {
    inMemoryCreds[name] = value;
  } else {
    delete inMemoryCreds[name];
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const primary = client ?? supabaseAdmin;

  if (!value) {
    try {
      await primary.from("integration_credentials").delete().eq("name", name);
    } catch {
      // Ignorar si la base de datos no está disponible
    }
    return;
  }

  const now = new Date().toISOString();
  let saved = false;

  try {
    const res = await primary
      .from("integration_credentials")
      .upsert({ name, value, updated_at: now, updated_by: userId }, { onConflict: "name" });
    if (!res.error) saved = true;
  } catch {
    // Si primary falla (por RLS o fetch), intentar con supabaseAdmin
  }

  if (!saved && primary !== supabaseAdmin) {
    try {
      const res = await supabaseAdmin
        .from("integration_credentials")
        .upsert({ name, value, updated_at: now, updated_by: userId }, { onConflict: "name" });
      if (!res.error) saved = true;
    } catch {
      // Las credenciales quedan preservadas en inMemoryCreds
    }
  }
}

function pick(stored: Record<string, string>, name: DingCredName) {
  return process.env[name] ?? stored[name] ?? inMemoryCreds[name];
}

export async function dingStatusInfo(client?: any, userId?: string) {
  const stored = await loadDingCreds(client);
  const hasApiKey = Boolean(pick(stored, "DINGCONNECT_API_KEY"));

  let liveBalanceUsd: number | null = null;
  let balanceCurrency = "USD";
  let balanceError: string | undefined;

  if (hasApiKey) {
    try {
      const balRes = await dingFetchBalance();
      if (balRes.ok) {
        liveBalanceUsd = balRes.balance;
        balanceCurrency = balRes.currency;
      } else {
        balanceError = balRes.error;
      }
    } catch (e: any) {
      balanceError = e?.message || "No se pudo consultar saldo DingConnect";
    }
  }

  let adminTopupWalletHTG = 0;
  let adminWalletUSD = 0;
  if (userId) {
    try {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { getUserWallet } = await import("@/lib/wallet-storage.server");
      const [wUsd, wHtgRec] = await Promise.all([
        getUserWallet(supabaseAdmin, userId, "USD"),
        getUserWallet(supabaseAdmin, userId, "HTG_RECARGAS"),
      ]);
      adminWalletUSD = Number(wUsd?.balance ?? 0);
      adminTopupWalletHTG = Number(wHtgRec?.balance ?? 0);
    } catch {
      // ignore
    }
  }

  const cachedUsd = stored["DINGCONNECT_LAST_SYNCED_BALANCE_USD"];
  const cachedHtg = stored["DINGCONNECT_LAST_SYNCED_BALANCE_HTG"];

  return {
    baseUrl: pick(stored, "DINGCONNECT_BASE_URL") ?? DEFAULT_BASE_URL,
    hasApiKey,
    hasWebhookSecret: Boolean(pick(stored, "DINGCONNECT_WEBHOOK_SECRET")),
    balanceUsd:
      liveBalanceUsd !== null
        ? liveBalanceUsd
        : cachedUsd && !isNaN(Number(cachedUsd))
          ? Number(cachedUsd)
          : null,
    balanceCurrency,
    balanceHtg: cachedHtg && !isNaN(Number(cachedHtg)) ? Number(cachedHtg) : null,
    lastSyncedAt: stored["DINGCONNECT_LAST_SYNCED_AT"] || null,
    adminWalletUSD,
    adminTopupWalletHTG,
    ...(balanceError ? { balanceError } : {}),
  };
}

export async function dingFetchBalance(): Promise<
  { ok: true; balance: number; currency: string } | { ok: false; error: string }
> {
  try {
    const raw = (await dingFetch("/GetBalance")) as {
      Balance?: number;
      CurrencyIso?: string;
    };
    const balance = Number(raw?.Balance ?? 0);
    const currency = String(raw?.CurrencyIso || "USD").toUpperCase();
    return { ok: true, balance: isNaN(balance) ? 0 : balance, currency };
  } catch (e: any) {
    return { ok: false, error: e?.message || "No se pudo consultar el saldo de DingConnect." };
  }
}

export async function dingSyncBalanceToAdmin(options: {
  userId: string;
  client?: any;
}): Promise<{
  ok: boolean;
  balanceUsd: number;
  balanceHtg: number;
  rateUsdToHtg: number;
  message: string;
}> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const sb = supabaseAdmin ?? options.client;

  const balRes = await dingFetchBalance();
  if (!balRes.ok) {
    throw new Error(balRes.error);
  }

  const balanceUsd = Math.round(balRes.balance * 100) / 100;

  let rateUsdToHtg = 132.5;
  try {
    const { data: tRate } = await sb
      .from("topup_rates")
      .select("rate")
      .eq("is_active", true)
      .eq("from_currency", "USD")
      .eq("to_currency", "HTG")
      .order("updated_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (tRate?.rate && Number(tRate.rate) > 0) {
      rateUsdToHtg = Number(tRate.rate);
    } else {
      const { data: eRate } = await sb
        .from("exchange_rates")
        .select("rate")
        .eq("is_active", true)
        .eq("from_currency", "USD")
        .eq("to_currency", "HTG")
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (eRate?.rate && Number(eRate.rate) > 0) {
        rateUsdToHtg = Number(eRate.rate);
      }
    }
  } catch {}

  const balanceHtg = Math.round(balanceUsd * rateUsdToHtg * 100) / 100;

  await saveDingCred("DINGCONNECT_LAST_SYNCED_BALANCE_USD", String(balanceUsd), options.userId, sb);
  await saveDingCred("DINGCONNECT_LAST_SYNCED_BALANCE_HTG", String(balanceHtg), options.userId, sb);
  await saveDingCred("DINGCONNECT_LAST_SYNCED_AT", new Date().toISOString(), options.userId, sb);

  const { getTargetAdminUserIds } = await import("@/lib/bazik.server");
  const { getUserWallet, setUserWalletBalance } = await import("@/lib/wallet-storage.server");
  const adminIds = await getTargetAdminUserIds(sb, options.userId);

  for (const adminId of adminIds) {
    try {
      const curUsdW = await getUserWallet(sb, adminId, "USD");
      await setUserWalletBalance(sb, adminId, "USD", balanceUsd, curUsdW);
    } catch (e) {
      console.warn(`[DingSync] Error actualizando USD admin ${adminId}:`, e);
    }
    try {
      const curHtgRecW = await getUserWallet(sb, adminId, "HTG_RECARGAS");
      await setUserWalletBalance(sb, adminId, "HTG_RECARGAS", balanceHtg, curHtgRecW);
    } catch (e) {
      console.warn(`[DingSync] Error actualizando HTG_RECARGAS admin ${adminId}:`, e);
    }
  }

  return {
    ok: true,
    balanceUsd,
    balanceHtg,
    rateUsdToHtg,
    message: `Saldo de DingConnect (${balanceUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })} ${balRes.currency} ≈ ${balanceHtg.toLocaleString("en-US", { minimumFractionDigits: 2 })} HTG) sincronizado en la billetera de los administradores.`,
  };
}

async function dingFetch(path: string, init?: RequestInit) {
  const stored = await loadDingCreds();
  const rawApiKey = pick(stored, "DINGCONNECT_API_KEY");
  const apiKey = sanitizeDingKey(rawApiKey);
  const configuredBaseUrl = (pick(stored, "DINGCONNECT_BASE_URL") ?? DEFAULT_BASE_URL)
    .trim()
    .replace(/\/$/, "");
  // The public DingConnect website is not the API host. Recover safely if it was
  // entered in the admin panel instead of the documented API base URL.
  let baseUrl = configuredBaseUrl;
  try {
    const parsed = new URL(configuredBaseUrl);
    if (parsed.hostname === "www.dingconnect.com" || parsed.hostname === "dingconnect.com") {
      baseUrl = DEFAULT_BASE_URL;
    } else {
      baseUrl = configuredBaseUrl;
    }
  } catch {
    baseUrl = DEFAULT_BASE_URL;
  }
  if (!apiKey)
    throw new Error("Falta DINGCONNECT_API_KEY: configúralo en Administración → DingConnect");

  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      api_key: apiKey,
      "Content-Type": "application/json",
      Accept: "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    const contentType = res.headers.get("content-type") ?? "";
    const isHtml = contentType.includes("text/html") || /^\s*<!doctype html|^\s*<html/i.test(text);
    console.error(
      `DingConnect ${path} falló [${res.status}] (content-type: ${contentType || "desconocido"}; HTML: ${isHtml})`,
    );
    throw new Error(
      isHtml
        ? `DingConnect [${res.status}]: el servidor devolvió una página HTML en vez de JSON. Revisa la URL base de la API y el acceso permitido por DingConnect.`
        : `DingConnect [${res.status}]: ${text.slice(0, 160)}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    return {} as unknown;
  }

  // DingConnect devuelve HTTP 200 incluso cuando la operación falla
  // lógicamente (saldo insuficiente, SKU inválido, etc.); el resultado real
  // viene en ResultCode/ErrorCodes dentro del cuerpo, no en el status HTTP.
  const body = parsed as { ResultCode?: number; ErrorCodes?: unknown[] };
  if (typeof body.ResultCode === "number" && body.ResultCode !== 1) {
    const codes = Array.isArray(body.ErrorCodes) ? body.ErrorCodes.join(", ") : "desconocido";
    console.error(`DingConnect ${path}: ResultCode=${body.ResultCode} ErrorCodes=${codes}`);
    throw new Error(`DingConnect rechazó la operación (código ${body.ResultCode}): ${codes}`);
  }

  return parsed;
}

export type DingProduct = {
  skuCode: string;
  operator: string;
  planName: string;
  countryCode: string;
  minValue: number | null;
  maxValue: number | null;
  currency: string;
  minSendValue?: number | null;
  maxSendValue?: number | null;
  sendCurrency?: string;
  minReceiveValue?: number | null;
  maxReceiveValue?: number | null;
  receiveCurrency?: string;
};

/** Nombre real de cada proveedor (GetProducts solo da un código interno como "4RHT"). */
async function dingProviderNames(countryCode: string): Promise<Record<string, string>> {
  try {
    const raw = (await dingFetch(
      `/GetProviders?countryIsos=${encodeURIComponent(countryCode.toUpperCase())}`,
    )) as { Items?: Array<{ ProviderCode?: unknown; Name?: unknown }> };
    const out: Record<string, string> = {};
    for (const p of raw.Items ?? []) {
      const code = String(p["ProviderCode"] ?? "");
      const name = String(p["Name"] ?? "");
      if (code && name) out[code] = name;
    }
    return out;
  } catch (e) {
    console.error("DingConnect: no se pudieron obtener los nombres de proveedor", e);
    return {};
  }
}

/** Catálogo de productos (operadores y montos) por país — solo recarga móvil real. */
export async function dingProducts(countryCode: string): Promise<DingProduct[]> {
  type DingProductItem = {
    SkuCode?: unknown;
    ProviderCode?: unknown;
    ProviderName?: unknown;
    CountryIso?: unknown;
    Benefits?: unknown;
    DefaultDisplayText?: unknown;
    Minimum?: {
      SendValue?: number;
      SendCurrencyIso?: string;
      ReceiveValue?: number;
      ReceiveCurrencyIso?: string;
    };
    Maximum?: {
      SendValue?: number;
      SendCurrencyIso?: string;
      ReceiveValue?: number;
      ReceiveCurrencyIso?: string;
    };
  };
  const [raw, providerNames] = await Promise.all([
    dingFetch(
      `/GetProducts?countryIsos=${encodeURIComponent(countryCode.toUpperCase())}`,
    ) as Promise<{
      Items?: DingProductItem[];
    }>,
    dingProviderNames(countryCode),
  ]);

  const items = (raw.Items ?? []).filter((p) => {
    const benefits = Array.isArray(p["Benefits"]) ? (p["Benefits"] as unknown[]) : [];
    // Solo recarga de saldo/minutos/datos móviles — DingConnect también mezcla
    // en el mismo catálogo tarjetas de regalo digitales (ej. Roblox) que usan
    // el mismo formato de número que un teléfono, pero no son recargas reales.
    return benefits.includes("Mobile");
  });

  return items.slice(0, 200).map((p) => {
    const code = String(p["ProviderCode"] ?? "");
    const isHaiti = String(p["CountryIso"] ?? countryCode).toUpperCase() === "HT";

    const recCurr = String(p["Minimum"]?.["ReceiveCurrencyIso"] ?? "").trim();
    const sendCurr = String(p["Minimum"]?.["SendCurrencyIso"] ?? "").trim();
    const destCurrency = isHaiti ? "HTG" : (recCurr || sendCurr || "HTG");

    const minRec = p["Minimum"]?.["ReceiveValue"] != null ? Number(p["Minimum"]?.["ReceiveValue"]) : null;
    const maxRec = p["Maximum"]?.["ReceiveValue"] != null ? Number(p["Maximum"]?.["ReceiveValue"]) : null;
    const minSend = p["Minimum"]?.["SendValue"] != null ? Number(p["Minimum"]?.["SendValue"]) : null;
    const maxSend = p["Maximum"]?.["SendValue"] != null ? Number(p["Maximum"]?.["SendValue"]) : null;

    let minValue = (minRec != null && minRec > 0) ? minRec : minSend;
    let maxValue = (maxRec != null && maxRec > 0) ? maxRec : maxSend;

    // Si el destino es Haití y DingConnect solo envió el costo mayorista en USD (SendValue),
    // convertimos el rango a HTG (~130 HTG/USD) para que el destinatario siempre vea y opere en HTG.
    if (isHaiti && (!minRec || minRec <= 0) && minSend != null && sendCurr === "USD") {
      minValue = Math.round(minSend * 130);
      maxValue = maxSend != null ? Math.round(maxSend * 130) : minValue;
    }

    return {
      skuCode: String(p["SkuCode"] ?? ""),
      operator: providerNames[code] || String(p["ProviderName"] ?? "") || code,
      planName: String(p["DefaultDisplayText"] ?? ""),
      countryCode: String(p["CountryIso"] ?? countryCode).toUpperCase(),
      minValue,
      maxValue,
      currency: destCurrency,
      minSendValue: minSend,
      maxSendValue: maxSend,
      sendCurrency: sendCurr,
      minReceiveValue: minRec,
      maxReceiveValue: maxRec,
      receiveCurrency: destCurrency,
    };
  });
}

export function normalizeDingSku(skuCode: string, operator?: string, countryCode?: string): string {
  const s = (skuCode || "").trim();
  const up = s.toUpperCase();
  const op = (operator || "").toLowerCase();
  const cc = (countryCode || "HT").toUpperCase();

  if (up === "DIGICEL_HTG" || (cc === "HT" && !s && op.includes("digicel"))) {
    return "HT_DC_TopUp";
  }
  if (up === "NATCOM_HTG" || (cc === "HT" && !s && op.includes("natcom"))) {
    return "HT_NM_TopUp";
  }
  return s || "HT_DC_TopUp";
}

async function resolveSendPayloadForDing(opts: {
  skuCode: string;
  sendValue: number;
  sendCurrency: string;
  accountNumber: string;
  distributorRef: string;
  receiveValue?: number | undefined;
  validateOnly: boolean;
}): Promise<Record<string, any>> {
  const skuCode = normalizeDingSku(opts.skuCode);
  const body: Record<string, any> = {
    SkuCode: skuCode,
    AccountNumber: opts.accountNumber,
    DistributorRef: opts.distributorRef,
    ValidateOnly: opts.validateOnly,
  };

  const wantsReceive = opts.receiveValue != null || opts.sendCurrency.toUpperCase() === "HTG";
  if (wantsReceive) {
    const targetReceive = Number(opts.receiveValue ?? opts.sendValue);
    try {
      const est = (await dingFetch("/EstimatePrices", {
        method: "POST",
        body: JSON.stringify([
          { SkuCode: skuCode, ReceiveValue: targetReceive, SendValue: 0, BatchItemRef: "est" },
        ]),
      })) as {
        Items?: Array<{
          Price?: { SendValue?: number; SendCurrencyIso?: string };
        }>;
      };
      const price = est.Items?.[0]?.Price;
      if (price && typeof price.SendValue === "number" && price.SendValue > 0) {
        body["SendValue"] = price.SendValue;
        body["SendCurrencyIso"] = price.SendCurrencyIso || "USD";
        return body;
      }
    } catch (e) {
      console.warn("DingConnect EstimatePrices fallback:", e);
    }
    body["ReceiveValue"] = targetReceive;
    body["SendValue"] = 0;
    return body;
  }

  body["SendValue"] = opts.sendValue;
  if (opts.sendCurrency) body["SendCurrencyIso"] = opts.sendCurrency;
  return body;
}

/** Envía la recarga al proveedor. La confirmación final llega por webhook. */
export async function dingSendTransfer(opts: {
  skuCode: string;
  sendValue: number;
  sendCurrency: string;
  accountNumber: string;
  distributorRef: string;
  receiveValue?: number;
}) {
  const body = await resolveSendPayloadForDing({ ...opts, validateOnly: false });

  const raw = (await dingFetch("/SendTransfer", {
    method: "POST",
    body: JSON.stringify(body),
  })) as {
    TransferRecord?: {
      TransferId?: string | number | { TransferRef?: string; DistributorRef?: string };
      ProcessingState?: string;
      ErrorCodes?: Array<{ Code?: string; Context?: string }>;
    };
  };

  const tid = raw.TransferRecord?.TransferId;
  const providerRef =
    tid && typeof tid === "object"
      ? tid.TransferRef
        ? String(tid.TransferRef)
        : null
      : tid != null
        ? String(tid)
        : null;

  const processingState = raw.TransferRecord?.ProcessingState ?? "Processing";
  if (processingState.toLowerCase() === "failed") {
    const errCodes = Array.isArray(raw.TransferRecord?.ErrorCodes)
      ? raw.TransferRecord.ErrorCodes.map((e) =>
          [e?.Code, e?.Context].filter(Boolean).join(": "),
        )
          .filter(Boolean)
          .join(", ")
      : "";
    throw new Error(
      errCodes
        ? `DingConnect rechazó la recarga: ${errCodes}`
        : "DingConnect rechazó la recarga (Failed).",
    );
  }

  return {
    providerRef,
    processingState,
  };
}

/**
 * Verifica con el operador real (sin cobrar ni enviar nada) que el número
 * existe y puede recibir este producto, usando SendTransfer con
 * ValidateOnly=true. No todos los operadores soportan esta validación —
 * en ese caso DingConnect no puede confirmar de antemano y se deja pasar.
 */
export async function dingValidateAccountNumber(opts: {
  skuCode: string;
  sendValue: number;
  sendCurrency: string;
  accountNumber: string;
  receiveValue?: number;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const body = await resolveSendPayloadForDing({
      ...opts,
      distributorRef: `validate-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      validateOnly: true,
    });

    const raw = (await dingFetch("/SendTransfer", {
      method: "POST",
      body: JSON.stringify(body),
    })) as {
      TransferRecord?: { ProcessingState?: string; ErrorCodes?: unknown[] };
    };
    const state = String(raw.TransferRecord?.ProcessingState ?? "").toLowerCase();
    if (state === "failed") {
      const codes = Array.isArray(raw.TransferRecord?.ErrorCodes)
        ? raw.TransferRecord.ErrorCodes.join(", ")
        : "";
      return {
        ok: false,
        reason: codes
          ? `El operador rechazó el número (${codes}).`
          : "El operador indicó que este número no es válido.",
      };
    }
    return { ok: true };
  } catch (e) {
    console.error("DingConnect: no se pudo validar el número", e);
    // Si la validación en sí falla (por ejemplo, el operador no la soporta),
    // no bloqueamos la recarga — solo no pudimos confirmar de antemano.
    return { ok: true };
  }
}

function timingSafeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256Hex(secret: string, message: string) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Verifica la notificación de DingConnect.
 * Acepta firma HMAC-SHA256 del cuerpo (`x-signature`) o el secreto compartido
 * enviado en `x-webhook-secret` / `?secret=`.
 */
export async function verifyDingWebhook(opts: {
  signatureHeader: string | null;
  sharedSecretHeader: string | null;
  rawBody: string;
}): Promise<{ ok: boolean; reason?: string }> {
  const stored = await loadDingCreds();
  const rawSecret =
    pick(stored, "DINGCONNECT_WEBHOOK_SECRET") ?? pick(stored, "DINGCONNECT_API_KEY");
  const secret = sanitizeDingKey(rawSecret);
  if (!secret) return { ok: false, reason: "Falta DINGCONNECT_WEBHOOK_SECRET o DINGCONNECT_API_KEY" };

  if (opts.sharedSecretHeader && timingSafeEqual(opts.sharedSecretHeader.trim(), secret)) {
    return { ok: true };
  }
  if (opts.signatureHeader) {
    const provided = opts.signatureHeader
      .replace(/^sha256=/i, "")
      .trim()
      .toLowerCase();
    const expected = await hmacSha256Hex(secret, opts.rawBody);
    if (timingSafeEqual(expected, provided)) return { ok: true };
  }
  return { ok: false, reason: "Firma o secreto inválido" };
}

type TopupStatus = "processing" | "completed" | "failed";

export function mapDingState(state: string): TopupStatus | null {
  switch (state.toLowerCase()) {
    case "complete":
    case "completed":
    case "success":
    case "succeeded":
    case "delivered":
      return "completed";
    case "processing":
    case "pending":
    case "inprogress":
    case "in_progress":
    case "submitted":
      return "processing";
    case "failed":
    case "error":
    case "cancelled":
    case "canceled":
    case "refunded":
      return "failed";
    default:
      return null;
  }
}

const STATUS_TEXT: Record<TopupStatus, { title: string; body: string }> = {
  processing: {
    title: "Recarga en proceso",
    body: "Tu recarga está siendo procesada por el operador.",
  },
  completed: {
    title: "Recarga completada",
    body: "El saldo ya fue acreditado en el número indicado.",
  },
  failed: {
    title: "Recarga no completada",
    body: "El operador rechazó la recarga. Devolvimos el monto a tu billetera.",
  },
};

/** Aplica el resultado del proveedor a la recarga (y devuelve el saldo si falló). */
export async function applyDingResult(opts: {
  reference: string;
  state: string;
  providerRef?: string | null;
  detail?: string | null;
}) {
  const next = mapDingState(opts.state);
  if (!next) return { ok: false, reason: `Estado no manejado: ${opts.state}` };

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: topup } = await supabaseAdmin
    .from("topups")
    .select("*")
    .eq("reference", opts.reference)
    .maybeSingle();

  if (!topup) return { ok: false, reason: `No existe la recarga ${opts.reference}` };
  if (topup.status === next) return { ok: true, unchanged: true, topupId: topup.id };
  if (["completed", "refunded"].includes(topup.status)) {
    return { ok: true, unchanged: true, topupId: topup.id };
  }

  const { error } = await supabaseAdmin
    .from("topups")
    .update({
      status: next,
      status_detail: opts.detail ?? null,
      ...(opts.providerRef ? { provider_ref: opts.providerRef } : {}),
    })
    .eq("id", topup.id);
  if (error) {
    console.error("DingConnect: no se pudo actualizar la recarga", error);
    return { ok: false, reason: error.message };
  }

  if (next === "failed" && !topup.refunded) {
    const payMethod = String(((topup as any).provider_response as any)?.["payment_method"] || "");
    const refundAmount = Number(topup.pay_amount ?? topup.amount ?? 0);
    const refundCurrency = String(topup.pay_currency ?? topup.currency ?? "HTG");

    if (topup.wallet_id && refundAmount > 0) {
      const walletId = topup.wallet_id;
      const { data: wallet } = await supabaseAdmin
        .from("wallets")
        .select("balance, currency")
        .eq("id", walletId)
        .maybeSingle();
      if (wallet) {
        await supabaseAdmin
          .from("wallets")
          .update({ balance: Number(wallet.balance) + refundAmount })
          .eq("id", walletId);
        await supabaseAdmin.from("wallet_transactions").insert({
          wallet_id: walletId,
          user_id: topup.user_id,
          kind: "topup_refund",
          amount: refundAmount,
          currency: wallet.currency || refundCurrency,
          description: `Devolución de recarga ${topup.reference}`,
        });
        await supabaseAdmin.from("topups").update({ refunded: true }).eq("id", topup.id);
      }
    } else if (payMethod === "agent_wallet" && topup.user_id && refundAmount > 0) {
      const { getUserWallet, setUserWalletBalance, recordWalletTx } = await import(
        "@/lib/wallet-storage.server"
      );
      const vWallet =
        (await getUserWallet(supabaseAdmin, topup.user_id, `${refundCurrency}_RECARGAS`)) ??
        (await getUserWallet(supabaseAdmin, topup.user_id, refundCurrency));
      if (vWallet) {
        const nextBal = Math.round((Number(vWallet.balance || 0) + refundAmount) * 100) / 100;
        const updated = await setUserWalletBalance(
          supabaseAdmin,
          topup.user_id,
          vWallet.currency,
          nextBal,
          vWallet,
        );
        await recordWalletTx(supabaseAdmin, {
          userId: topup.user_id,
          walletId: updated.id,
          kind: "agent_topup_refund",
          amount: refundAmount,
          currency: vWallet.currency,
          description: `Devolución de recarga ${topup.reference}`,
        });
        await supabaseAdmin.from("topups").update({ refunded: true }).eq("id", topup.id);
      }
    }
  }

  const text = STATUS_TEXT[next];
  await supabaseAdmin.from("notifications").insert({
    user_id: topup.user_id,
    title: `${text.title} · ${topup.reference}`,
    body: text.body,
  });

  return { ok: true, topupId: topup.id, status: next };
}

/**
 * Se llama desde los webhooks de Stripe/Mercado Pago cuando se confirma (o falla)
 * el pago externo de una recarga con payment_method distinto de 'wallet'. Si el
 * pago fue aprobado, dispara el envío real a DingConnect; si falló, marca la
 * recarga como fallida (sin reembolso de billetera, ya que nunca se descontó de
 * ahí — el reembolso del pago externo debe gestionarse en Stripe/Mercado Pago).
 */
export async function applyExternalTopupPayment(reference: string, outcome: "paid" | "failed") {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: topup } = await supabaseAdmin
    .from("topups")
    .select("*")
    .eq("reference", reference)
    .maybeSingle();

  if (!topup) return { ok: false, reason: `No existe la recarga ${reference}` };
  if (topup.status !== "pending") {
    return { ok: true, unchanged: true, topupId: topup.id };
  }

  if (outcome === "failed") {
    await supabaseAdmin
      .from("topups")
      .update({ status: "failed", status_detail: "Pago externo rechazado o cancelado" })
      .eq("id", topup.id);
    await supabaseAdmin.from("notifications").insert({
      user_id: topup.user_id,
      title: `Recarga no completada · ${topup.reference}`,
      body: "El pago no se pudo confirmar, la recarga fue cancelada.",
    });
    return { ok: true, topupId: topup.id, status: "failed" };
  }

  // Pago confirmado: marcar en proceso y disparar el envío real a DingConnect.
  await supabaseAdmin.from("topups").update({ status: "processing" }).eq("id", topup.id);

  try {
    const res = await dingSendTransfer({
      skuCode: topup.sku_code,
      sendValue: Number(topup.amount),
      sendCurrency: topup.currency,
      accountNumber: topup.phone,
      distributorRef: topup.reference,
    });
    return applyDingResult({
      reference: topup.reference,
      state: res.processingState,
      providerRef: res.providerRef,
    });
  } catch (e) {
    console.error("DingConnect: falló el envío tras pago externo confirmado", e);
    return applyDingResult({
      reference: topup.reference,
      state: "failed",
      detail: (e as Error).message,
    });
  }
}
