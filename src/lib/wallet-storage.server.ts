/**
 * Capa unificada de lectura, escritura y auditoría de billeteras de usuarios y agentes.
 *
 * Soporta de forma transparente tanto las filas reales de `public.wallets` como las
 * billeteras virtuales almacenadas en `public.integration_credentials`
 * (`AGENT_VIRTUAL_WALLET_<userId>_<currency>`) cuando el constraint heredado
 * `wallets_currency_check` de PostgreSQL rechaza monedas como MXN, CLP o *_RECARGAS.
 */

export type UnifiedWallet = {
  id: string;
  user_id: string;
  currency: string;
  balance: number;
  status: string;
  created_at?: string;
  updated_at?: string;
  isVirtual: boolean;
};

export function virtualWalletKey(userId: string, currency: string): string {
  return `AGENT_VIRTUAL_WALLET_${userId}_${currency.toUpperCase()}`;
}

function parseVirtualRow(name: string, value: string): UnifiedWallet | null {
  try {
    const parsed = JSON.parse(value);
    if (!parsed?.user_id || !parsed?.currency) return null;
    return {
      id: String(parsed.id || name),
      user_id: String(parsed.user_id),
      currency: String(parsed.currency).toUpperCase(),
      balance: Number(parsed.balance) || 0,
      status: String(parsed.status || "active"),
      created_at: parsed.created_at,
      updated_at: parsed.updated_at,
      isVirtual: true,
    };
  } catch {
    return null;
  }
}

/**
 * Obtiene todas las billeteras del sistema (reales + virtuales) combinadas.
 */
export async function fetchAllMergedWallets(
  supabaseAdmin: any,
  userIds?: string[],
): Promise<UnifiedWallet[]> {
  let realQuery = supabaseAdmin.from("wallets").select("id, user_id, currency, balance, status, created_at, updated_at");
  if (userIds && userIds.length > 0) {
    realQuery = realQuery.in("user_id", userIds);
  }

  const [{ data: realRows }, { data: vCreds }] = await Promise.all([
    realQuery,
    supabaseAdmin
      .from("integration_credentials")
      .select("name, value")
      .like("name", "AGENT_VIRTUAL_WALLET_%"),
  ]);

  const userIdSet = userIds && userIds.length > 0 ? new Set(userIds) : null;
  const merged = new Map<string, UnifiedWallet>();

  for (const r of realRows ?? []) {
    const cur = String(r.currency || "").toUpperCase();
    const key = `${r.user_id}::${cur}`;
    merged.set(key, {
      id: r.id,
      user_id: r.user_id,
      currency: cur,
      balance: Number(r.balance) || 0,
      status: r.status || "active",
      created_at: r.created_at,
      updated_at: r.updated_at,
      isVirtual: false,
    });
  }

  for (const vc of vCreds ?? []) {
    const parsed = parseVirtualRow(vc.name, vc.value);
    if (!parsed) continue;
    if (userIdSet && !userIdSet.has(parsed.user_id)) continue;
    const key = `${parsed.user_id}::${parsed.currency}`;
    // Si ya existe en tabla real con saldo > 0, mantener la real; de lo contrario usar la virtual
    const existing = merged.get(key);
    if (!existing || (existing.balance === 0 && parsed.balance > 0)) {
      merged.set(key, parsed);
    }
  }

  return Array.from(merged.values());
}

/**
 * Busca la billetera de un usuario en una moneda específica (real primero, luego virtual).
 */
export async function getUserWallet(
  supabaseAdmin: any,
  userId: string,
  currency: string,
): Promise<UnifiedWallet | null> {
  const cur = currency.toUpperCase();
  const { data: real } = await supabaseAdmin
    .from("wallets")
    .select("*")
    .eq("user_id", userId)
    .eq("currency", cur)
    .maybeSingle();

  if (real) {
    return {
      id: real.id,
      user_id: real.user_id,
      currency: cur,
      balance: Number(real.balance) || 0,
      status: real.status || "active",
      created_at: real.created_at,
      updated_at: real.updated_at,
      isVirtual: false,
    };
  }

  const vKey = virtualWalletKey(userId, cur);
  const { data: vCred } = await supabaseAdmin
    .from("integration_credentials")
    .select("name, value")
    .eq("name", vKey)
    .maybeSingle();

  if (vCred?.value) {
    return parseVirtualRow(vCred.name, vCred.value);
  }

  return null;
}

/**
 * Actualiza (o crea) el saldo de una billetera real o virtual de forma segura.
 */
export async function setUserWalletBalance(
  supabaseAdmin: any,
  userId: string,
  currency: string,
  newBalance: number,
  existing?: UnifiedWallet | null,
): Promise<UnifiedWallet> {
  const cur = currency.toUpperCase();
  const rounded = Math.round(newBalance * 100) / 100;
  const now = new Date().toISOString();
  const vKey = virtualWalletKey(userId, cur);

  const target = existing ?? (await getUserWallet(supabaseAdmin, userId, cur));

  if (target && !target.isVirtual && !target.id.startsWith("virt-")) {
    const { error } = await supabaseAdmin
      .from("wallets")
      .update({ balance: rounded, updated_at: now })
      .eq("id", target.id);
    if (!error) {
      return { ...target, balance: rounded, updated_at: now };
    }
    if (!error.message?.includes("wallets_currency_check")) {
      throw new Error(error.message);
    }
  }

  if (!target) {
    // Intentar insertar en tabla real wallets primero
    const { data: created, error: createErr } = await supabaseAdmin
      .from("wallets")
      .insert({
        user_id: userId,
        currency: cur,
        balance: rounded,
        status: "active",
      })
      .select("*")
      .single();

    if (!createErr && created) {
      return {
        id: created.id,
        user_id: userId,
        currency: cur,
        balance: rounded,
        status: "active",
        created_at: created.created_at,
        updated_at: created.updated_at,
        isVirtual: false,
      };
    }

    if (createErr && !createErr.message?.includes("wallets_currency_check")) {
      throw new Error(createErr.message);
    }
  }

  // Fallback resiliente en integration_credentials
  const virtId = target?.id || `virt-${Date.now()}`;
  const payload = {
    id: virtId,
    user_id: userId,
    currency: cur,
    balance: rounded,
    status: "active",
    created_at: target?.created_at || now,
    updated_at: now,
  };

  const { error: upsertErr } = await supabaseAdmin.from("integration_credentials").upsert({
    name: vKey,
    value: JSON.stringify(payload),
    updated_at: now,
  });
  if (upsertErr) {
    throw new Error(upsertErr.message);
  }

  return { ...payload, isVirtual: true };
}

/**
 * Descuenta un monto positivo de la billetera usando control de concurrencia optimista (CAS)
 * para impedir doble gasto si llegan solicitudes paralelas al mismo instante.
 */
export async function atomicDebitUserWallet(
  supabaseAdmin: any,
  userId: string,
  currency: string,
  debitAmount: number,
  existing?: UnifiedWallet | null,
): Promise<UnifiedWallet> {
  if (!Number.isFinite(debitAmount) || debitAmount <= 0) {
    throw new Error("El monto a descontar debe ser mayor a 0.");
  }

  const cur = currency.toUpperCase();
  const target = existing ?? (await getUserWallet(supabaseAdmin, userId, cur));
  if (!target) {
    throw new Error(`No se encontró una billetera activa en ${cur}.`);
  }

  const currentBal = Number(target.balance) || 0;
  if (currentBal < debitAmount || currentBal <= 0) {
    throw new Error(
      `Saldo insuficiente en ${cur}. Saldo actual: ${currentBal.toLocaleString()}, requerido: ${debitAmount.toLocaleString()}.`,
    );
  }

  const nextBal = Math.round((currentBal - debitAmount) * 100) / 100;
  const now = new Date().toISOString();

  if (!target.isVirtual && !target.id.startsWith("virt-")) {
    const { data: updatedRows, error } = await supabaseAdmin
      .from("wallets")
      .update({ balance: nextBal, updated_at: now })
      .eq("id", target.id)
      .eq("user_id", userId)
      .eq("balance", target.balance)
      .gte("balance", debitAmount)
      .select("*")
      .limit(1);

    if (error) {
      throw new Error(error.message);
    }
    if (!updatedRows || updatedRows.length === 0) {
      throw new Error(
        "Operación concurrente detectada o saldo modificado simultáneamente. Recarga la página e intenta de nuevo.",
      );
    }
    const row = updatedRows[0];
    return {
      id: row.id,
      user_id: userId,
      currency: cur,
      balance: Number(row.balance) || 0,
      status: row.status || "active",
      created_at: row.created_at,
      updated_at: row.updated_at,
      isVirtual: false,
    };
  }

  // Billetera virtual en integration_credentials con CAS por valor previo
  const vKey = virtualWalletKey(userId, cur);
  const { data: curCred } = await supabaseAdmin
    .from("integration_credentials")
    .select("name, value")
    .eq("name", vKey)
    .maybeSingle();

  if (!curCred?.value) {
    throw new Error("La billetera virtual ya no está disponible.");
  }

  let parsed: any;
  try {
    parsed = JSON.parse(curCred.value);
  } catch {
    throw new Error("Estado de billetera inválido.");
  }

  const freshBal = Number(parsed?.balance) || 0;
  if (freshBal < debitAmount) {
    throw new Error(
      `Saldo insuficiente en ${cur}. Saldo actual: ${freshBal.toLocaleString()}, requerido: ${debitAmount.toLocaleString()}.`,
    );
  }

  const updatedPayload = {
    id: String(parsed.id || target.id || `virt-${Date.now()}`),
    user_id: userId,
    currency: cur,
    balance: Math.round((freshBal - debitAmount) * 100) / 100,
    status: String(parsed.status || "active"),
    created_at: parsed.created_at || target.created_at || now,
    updated_at: now,
  };

  const { data: vUpdated, error: vErr } = await supabaseAdmin
    .from("integration_credentials")
    .update({
      value: JSON.stringify(updatedPayload),
      updated_at: now,
    })
    .eq("name", vKey)
    .eq("value", curCred.value)
    .select("name")
    .limit(1);

  if (vErr) throw new Error(vErr.message);
  if (!vUpdated || vUpdated.length === 0) {
    throw new Error(
      "Operación concurrente detectada o saldo modificado simultáneamente. Intenta de nuevo.",
    );
  }

  return { ...updatedPayload, isVirtual: true };
}

/**
 * Obtiene un UUID real de la tabla `wallets` para usarlo como clave foránea en
 * `wallet_transactions` cuando la operación ocurrió sobre una billetera virtual.
 */
async function resolveAnchorWalletUuid(supabaseAdmin: any, userId: string): Promise<string | null> {
  const { data: anyReal } = await supabaseAdmin
    .from("wallets")
    .select("id")
    .eq("user_id", userId)
    .limit(1)
    .maybeSingle();

  if (anyReal?.id) return anyReal.id;

  // Crear billetera ancla en USD (permitida por wallets_currency_check) con saldo 0
  const { data: created } = await supabaseAdmin
    .from("wallets")
    .insert({ user_id: userId, currency: "USD", balance: 0, status: "active" })
    .select("id")
    .single();

  return created?.id ?? null;
}

/**
 * Registra un movimiento en `wallet_transactions` garantizando que funcione tanto
 * para billeteras reales como virtuales (MXN, CLP, *_RECARGAS, etc.).
 */
export async function recordWalletTx(
  supabaseAdmin: any,
  params: {
    userId: string;
    walletId?: string | null;
    kind: string;
    amount: number;
    currency: string;
    description: string;
  },
): Promise<void> {
  try {
    let realUuid: string | null =
      params.walletId && !params.walletId.startsWith("virt-") ? params.walletId : null;

    if (!realUuid) {
      realUuid = await resolveAnchorWalletUuid(supabaseAdmin, params.userId);
    }
    if (!realUuid) return;

    const { error } = await supabaseAdmin.from("wallet_transactions").insert({
      wallet_id: realUuid,
      user_id: params.userId,
      kind: params.kind,
      amount: params.amount,
      currency: params.currency.toUpperCase(),
      description: params.description,
    });
    if (error) {
      console.warn("[recordWalletTx] Insert warning:", error.message);
    }
  } catch (err) {
    console.warn("[recordWalletTx] Non-fatal error:", err);
  }
}
