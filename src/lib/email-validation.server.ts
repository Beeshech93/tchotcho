/**
 * Validación estricta de correos electrónicos reales (servidor).
 * - Bloquea dominios temporales, desechables, de prueba y reservados (RFC 2606).
 * - Detecta errores de escritura comunes en dominios populares (ej. gmial.com).
 * - Verifica registros DNS MX reales vía DNS-over-HTTPS para asegurar que el
 *   dominio realmente recibe correos electrónicos.
 */

const BLOCKED_DOMAINS = new Set([
  // Dominios de prueba / reserva / escáneres
  "example.com",
  "example.org",
  "example.net",
  "test.com",
  "test.org",
  "test.net",
  "teste.com",
  "prueba.com",
  "fake.com",
  "fakeemail.com",
  "invalid.com",
  "localhost",
  "localhost.localdomain",
  "euploading.com",
  "mailhook.dev",
  "zq7k2m9x.com",
  // Proveedores de correos desechables / temporales
  "mailinator.com",
  "mailinator.net",
  "mailinator2.com",
  "guerrillamail.com",
  "guerrillamail.org",
  "guerrillamail.net",
  "guerrillamail.biz",
  "guerrillamail.de",
  "guerrillamailblock.com",
  "sharklasers.com",
  "grr.la",
  "pokemail.net",
  "spam4.me",
  "yopmail.com",
  "yopmail.fr",
  "yopmail.net",
  "cool.fr.nf",
  "jetable.fr.nf",
  "tempmail.com",
  "temp-mail.org",
  "temp-mail.io",
  "temp-mail.ru",
  "10minutemail.com",
  "10minutemail.net",
  "10minutemail.org",
  "minutemail.com",
  "trashmail.com",
  "trashmail.net",
  "trashmail.me",
  "trashmail.org",
  "throwaway.email",
  "throwawaymail.com",
  "fakeinbox.com",
  "dispostable.com",
  "getnada.com",
  "nada.email",
  "mohmal.com",
  "maildrop.cc",
  "mailnesia.com",
  "mintemail.com",
  "emailondeck.com",
  "burnermail.io",
  "tempail.com",
  "tempinbox.com",
  "getairmail.com",
  "mailcatch.com",
  "mytemp.email",
  "harakirimail.com",
  "inboxbear.com",
  "moakt.com",
  "moakt.ws",
  "tmail.ws",
  "tmpmail.org",
  "tmpmail.net",
  "mailtemp.net",
  "spamgourmet.com",
  "spambox.us",
  "discard.email",
  "crazymailing.com",
  "mailsac.com",
  "33mail.com",
  "anonaddy.com",
  "simplelogin.co",
]);

const BLOCKED_TLDS = new Set(["test", "example", "invalid", "localhost", "local", "internal"]);

const COMMON_DOMAIN_TYPOS: Record<string, string> = {
  "gmial.com": "gmail.com",
  "gamil.com": "gmail.com",
  "gmal.com": "gmail.com",
  "gnail.com": "gmail.com",
  "gmaill.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.co": "gmail.com",
  "gmail.cm": "gmail.com",
  "hotmal.com": "hotmail.com",
  "hotmial.com": "hotmail.com",
  "hotamil.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com",
  "outllok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "yaho.com": "yahoo.com",
  "yahooo.com": "yahoo.com",
  "yahoo.con": "yahoo.com",
  "iclod.com": "icloud.com",
  "icoud.com": "icloud.com",
  "icloud.con": "icloud.com",
};

// Proveedores principales confiables (acelera respuesta sin perder seguridad)
const TRUSTED_MAJOR_PROVIDERS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "yahoo.es",
  "yahoo.fr",
  "icloud.com",
  "me.com",
  "mac.com",
  "proton.me",
  "protonmail.com",
  "aol.com",
  "zoho.com",
]);

export type EmailValidationResult =
  | { ok: true; email: string }
  | { ok: false; reason: string };

async function queryDohMx(url: string): Promise<{ status: number; answers: any[] } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4500);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/dns-json" },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { Status?: number; Answer?: any[] };
    return {
      status: typeof json.Status === "number" ? json.Status : -1,
      answers: Array.isArray(json.Answer) ? json.Answer : [],
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const mxCache = new Map<string, { valid: boolean; expiresAt: number }>();

async function domainHasValidMx(domain: string): Promise<boolean> {
  const cached = mxCache.get(domain);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.valid;
  }

  const encoded = encodeURIComponent(domain);
  const endpoints = [
    `https://cloudflare-dns.com/dns-query?name=${encoded}&type=MX`,
    `https://dns.google/resolve?name=${encoded}&type=MX`,
  ];

  for (const endpoint of endpoints) {
    const dnsRes = await queryDohMx(endpoint);
    if (!dnsRes) continue;

    // NXDOMAIN (3) o SERVFAIL (2) => dominio inexistente o roto
    if (dnsRes.status !== 0) {
      mxCache.set(domain, { valid: false, expiresAt: Date.now() + 3600_000 });
      return false;
    }

    // Buscar al menos un registro MX (type 15) válido (que no sea Null MX "." de RFC 7505)
    const validMx = dnsRes.answers.some((ans) => {
      if (ans?.type !== 15 || typeof ans?.data !== "string") return false;
      const parts = ans.data.trim().split(/\s+/);
      const exchange = (parts[parts.length - 1] || "").trim();
      return exchange.length > 1 && exchange !== ".";
    });

    mxCache.set(domain, { valid: validMx, expiresAt: Date.now() + 3600_000 });
    return validMx;
  }

  // Si ambos servicios DNS no respondieron por red, no cachear
  return true;
}

/** Verificación rápida síncrona contra dominios desechables, TLDs reservados y formato. */
export function isBlockedOrFakeEmailDomain(rawEmail: string): {
  blocked: boolean;
  reason?: string;
} {
  const email = String(rawEmail ?? "")
    .toLowerCase()
    .trim();
  const atIndex = email.lastIndexOf("@");
  if (!email || atIndex <= 0) {
    return { blocked: true, reason: "Correo electrónico inválido." };
  }
  const domain = email.slice(atIndex + 1);
  const tld = domain.split(".").pop() || "";
  if (BLOCKED_TLDS.has(tld) || tld.length < 2) {
    return {
      blocked: true,
      reason: "No se permiten correos de prueba o dominios no válidos.",
    };
  }
  for (const blocked of BLOCKED_DOMAINS) {
    if (domain === blocked || domain.endsWith(`.${blocked}`)) {
      return {
        blocked: true,
        reason: "No se permiten correos temporales, desechables o de prueba.",
      };
    }
  }
  return { blocked: false };
}

/**
 * Valida que un correo electrónico tenga formato correcto, no pertenezca a dominios
 * temporales/de prueba y tenga servidores de correo MX reales.
 */
export async function validateRealEmail(rawEmail: string): Promise<EmailValidationResult> {
  const email = String(rawEmail ?? "")
    .toLowerCase()
    .trim();

  if (!email || email.length > 254) {
    return { ok: false, reason: "Ingresa un correo electrónico válido." };
  }

  const basicRegex = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/;
  if (!basicRegex.test(email)) {
    return { ok: false, reason: "El formato del correo electrónico no es válido." };
  }

  const atIndex = email.lastIndexOf("@");
  const localPart = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);

  if (!localPart || localPart.length > 64 || localPart.startsWith(".") || localPart.endsWith(".") || localPart.includes("..")) {
    return { ok: false, reason: "El formato del correo electrónico no es válido." };
  }

  // Verificar sugerencia por error tipográfico común
  const typoSuggestion = COMMON_DOMAIN_TYPOS[domain];
  if (typoSuggestion) {
    return {
      ok: false,
      reason: `El dominio "${domain}" no parece válido. ¿Quisiste escribir "${localPart}@${typoSuggestion}"?`,
    };
  }

  // Bloquear TLDs reservados (RFC 2606)
  const tld = domain.split(".").pop() || "";
  if (BLOCKED_TLDS.has(tld) || tld.length < 2) {
    return {
      ok: false,
      reason: "No se permiten correos de prueba o dominios no válidos. Usa un correo electrónico real.",
    };
  }

  // Bloquear dominios desechables, temporales o de prueba (incluyendo subdominios)
  for (const blocked of BLOCKED_DOMAINS) {
    if (domain === blocked || domain.endsWith(`.${blocked}`)) {
      return {
        ok: false,
        reason:
          "No se permiten correos temporales, desechables o de prueba. Debes registrarte con un correo electrónico real.",
      };
    }
  }

  // Si es un proveedor principal verificado, no hace falta consultar DNS externo
  if (TRUSTED_MAJOR_PROVIDERS.has(domain)) {
    return { ok: true, email };
  }

  // Verificar registros MX reales del dominio personalizado / corporativo
  const hasMx = await domainHasValidMx(domain);
  if (!hasMx) {
    return {
      ok: false,
      reason: `El dominio "${domain}" no tiene un servidor de correo real activo. Ingresa un correo electrónico real que pueda recibir mensajes.`,
    };
  }

  return { ok: true, email };
}

/**
 * Verificación de correo para sesiones autenticadas existentes (incluye caché de MX).
 */
export async function verifyAccountEmailAllowed(rawEmail: string): Promise<EmailValidationResult> {
  const fast = isBlockedOrFakeEmailDomain(rawEmail);
  if (fast.blocked) {
    return { ok: false, reason: fast.reason || "Correo no permitido." };
  }
  return validateRealEmail(rawEmail);
}

/**
 * Lanza un error descriptivo si el correo no es real o no puede recibir mensajes.
 */
export async function assertRealEmail(rawEmail: string): Promise<string> {
  const res = await validateRealEmail(rawEmail);
  if (!res.ok) {
    throw new Error(res.reason);
  }
  return res.email;
}
