import { toast } from "sonner";
import {
  deliveryLabel,
  money,
  paymentLabel,
  shortDate,
  STATUS_LABEL,
  type TransferStatus,
} from "@/lib/remesa";

export const TOPUP_STATUSES = ["pending", "processing", "completed", "failed", "refunded"] as const;
export type TopupStatus = (typeof TOPUP_STATUSES)[number];

export const TOPUP_STATUS_LABEL: Record<string, string> = {
  pending: "Pendiente",
  processing: "Procesando",
  completed: "Completada",
  successful: "Completada",
  failed: "Fallida",
  refunded: "Reembolsada",
  cancelled: "Cancelada",
};

export const TOPUP_STATUS_TONE: Record<string, string> = {
  pending: "bg-amber-50 text-amber-900 border border-amber-300 font-bold",
  processing: "bg-purple-50 text-purple-900 border border-purple-300 font-bold",
  completed: "bg-emerald-50 text-emerald-900 border border-emerald-300 font-bold",
  successful: "bg-emerald-50 text-emerald-900 border border-emerald-300 font-bold",
  failed: "bg-rose-50 text-rose-900 border border-rose-300 font-bold",
  refunded: "bg-slate-100 text-slate-800 border border-slate-300 font-semibold",
  cancelled: "bg-rose-50 text-rose-900 border border-rose-300 font-bold",
};

/**
 * Formatea el nombre y teléfono de quien realizó una transacción para mostrarlo en el recibo.
 */
export function formatPerformer(
  person?: { full_name?: string | null; phone?: string | null; email?: string | null } | null,
  fallback?: string | null,
): string {
  const name = person?.full_name?.trim();
  const phone = person?.phone?.trim();
  const email = person?.email?.trim();
  if (name && phone) return `${name} (${phone})`;
  if (name) return name;
  if (phone) return phone;
  if (email) return email;
  return fallback?.trim() || "Usuario Tcho-Tcho";
}

function escapeHtml(v: unknown): string {
  return String(v ?? "").replace(
    /[&<>"]/g,
    (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch,
  );
}

const RECEIPT_STYLES = `body{font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;max-width:680px;margin:30px auto;padding:24px;color:#172033;background:#fff}.header{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #02531C;padding-bottom:16px;margin-bottom:20px}.logo{height:46px;max-width:200px;object-fit:contain}.ref-bar{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 14px;margin-bottom:20px;font-size:14px;color:#166534;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}.row{display:flex;justify-content:space-between;border-bottom:1px solid #eee;padding:12px 0;gap:12px}.row span{color:#64748b}.row strong{color:#0f172a;text-align:right}.footer{text-align:center;font-size:12px;color:#94a3b8;margin-top:24px}.btn-print{background:#02531C;color:#fff;border:none;padding:12px 24px;border-radius:8px;font-weight:bold;cursor:pointer;font-size:15px;width:100%;margin-top:24px}.btn-print:hover{background:#014116}@media print{.btn-print{display:none}body{margin:0;padding:0}}`;

export type TopupReceiptInput = {
  id?: string;
  reference: string;
  created_at: string;
  status: string;
  operator?: string | null;
  sku_code?: string | null;
  phone: string;
  country_code?: string | null;
  origin_country?: string | null;
  payment_method?: string | null;
  amount: number | string;
  currency: string;
  pay_amount?: number | string | null;
  pay_currency?: string | null;
  provider_ref?: string | null;
  provider_response?: Record<string, any> | null;
  status_detail?: string | null;
};

/**
 * Abre una ventana de recibo imprimible/PDF para una recarga telefónica,
 * incluyendo siempre quién realizó la transacción.
 */
export function openTopupReceipt(t: TopupReceiptInput, performerName?: string | null) {
  const w = window.open("", "_blank", "width=800,height=700");
  if (!w) {
    toast.error("Permite las ventanas emergentes para generar el recibo.");
    return;
  }

  const meta = (t.provider_response || {}) as Record<string, any>;
  const statusText = TOPUP_STATUS_LABEL[t.status] ?? t.status;
  const paymentName = paymentLabel(t.payment_method || meta["payment_method"] || "wallet");
  const payAmount = Number(t.pay_amount ?? t.amount ?? 0);
  const payCurrency = t.pay_currency || t.currency || "HTG";
  const recvAmount = Number(t.amount ?? 0);
  const recvCurrency = t.currency || "HTG";
  const originLabel = t.origin_country || meta["origin_country"] || payCurrency;
  const destLabel = t.country_code || recvCurrency;
  const performedBy = performerName?.trim() || "Usuario Tcho-Tcho";

  w.document.write(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Recibo ${escapeHtml(t.reference)}</title><style>${RECEIPT_STYLES}</style></head><body><div class="header"><img src="${window.location.origin}/logo.png" alt="Tcho-Tcho" class="logo" onerror="this.style.display='none';document.getElementById('logo-fallback').style.display='block';" /><h1 id="logo-fallback" style="display:none;color:#02531C;margin:0;font-size:24px;">TCHO-TCHO</h1><div style="text-align:right;"><h2 style="margin:0;color:#02531C;font-size:18px;">Recibo de recarga</h2><span style="font-size:12px;color:#64748b;">Tcho-Tcho Digital Banking</span></div></div><div class="ref-bar"><span>Referencia: <strong>${escapeHtml(t.reference)}</strong></span><span>Fecha: ${escapeHtml(shortDate(t.created_at))}</span></div><div class="row"><span>Estado</span><strong style="color:#02531C;">${escapeHtml(statusText)}</strong></div><div class="row"><span>Realizado por</span><strong style="color:#02531C;">${escapeHtml(performedBy)}</strong></div><div class="row"><span>Operador</span><strong>${escapeHtml(t.operator || t.sku_code || "Telefonía")}</strong></div><div class="row"><span>Número recargado</span><strong>${escapeHtml(t.phone)}</strong></div><div class="row"><span>Países</span><strong>${escapeHtml(originLabel)} → ${escapeHtml(destLabel)}</strong></div><div class="row"><span>Método de pago</span><strong>${escapeHtml(paymentName)}</strong></div><div class="row"><span>Monto pagado</span><strong>${escapeHtml(money(payAmount, payCurrency))}</strong></div><div class="row"><span>Monto recibido</span><strong style="color:#02531C;font-size:16px;">${escapeHtml(money(recvAmount, recvCurrency))}</strong></div>${t.provider_ref ? `<div class="row"><span>Ref. proveedor</span><strong>${escapeHtml(t.provider_ref)}</strong></div>` : ""}${t.status_detail ? `<div class="row"><span>Detalle</span><strong>${escapeHtml(t.status_detail)}</strong></div>` : ""}<p class="footer">Recibo informativo de Tcho-Tcho Digital Banking.</p><button class="btn-print" onclick="window.print()">Imprimir / Guardar como PDF</button></body></html>`,
  );
  w.document.close();
}

export type TransferReceiptInput = {
  reference: string;
  created_at: string;
  status: string;
  recipient_name: string;
  recipient_phone?: string | null;
  origin_country?: string | null;
  destination_country?: string | null;
  payment_method?: string | null;
  delivery_method?: string | null;
  amount_send: number | string;
  total_send?: number | string | null;
  send_currency: string;
  amount_receive: number | string;
  receive_currency: string;
};

/**
 * Abre una ventana de recibo imprimible/PDF para un envío de dinero,
 * incluyendo siempre quién realizó la transacción (y el agente si aplica).
 */
export function openTransferReceipt(
  t: TransferReceiptInput,
  opts?: { performerName?: string | null | undefined; agentName?: string | null | undefined },
) {
  const w = window.open("", "_blank", "width=800,height=700");
  if (!w) {
    toast.error("Permite las ventanas emergentes para generar el recibo.");
    return;
  }

  const statusText = STATUS_LABEL[t.status as TransferStatus] ?? t.status;
  const paymentName = paymentLabel(t.payment_method || "");
  const deliveryName = t.delivery_method ? deliveryLabel(t.delivery_method) : "";
  const performedBy =
    opts?.performerName?.trim() || opts?.agentName?.trim() || "Usuario Tcho-Tcho";
  const showSeparateAgent =
    Boolean(opts?.agentName?.trim()) && opts?.agentName?.trim() !== performedBy;

  w.document.write(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Recibo ${escapeHtml(t.reference)}</title><style>${RECEIPT_STYLES}</style></head><body><div class="header"><img src="${window.location.origin}/logo.png" alt="Tcho-Tcho" class="logo" onerror="this.style.display='none';document.getElementById('logo-fallback').style.display='block';" /><h1 id="logo-fallback" style="display:none;color:#02531C;margin:0;font-size:24px;">TCHO-TCHO</h1><div style="text-align:right;"><h2 style="margin:0;color:#02531C;font-size:18px;">Recibo de transacción</h2><span style="font-size:12px;color:#64748b;">Tcho-Tcho Digital Banking</span></div></div><div class="ref-bar"><span>Referencia: <strong>${escapeHtml(t.reference)}</strong></span><span>Fecha: ${escapeHtml(shortDate(t.created_at))}</span></div><div class="row"><span>Estado</span><strong style="color:#02531C;">${escapeHtml(statusText)}</strong></div><div class="row"><span>Realizado por</span><strong style="color:#02531C;">${escapeHtml(performedBy)}</strong></div>${showSeparateAgent ? `<div class="row"><span>Agente que procesó</span><strong style="color:#02531C;">${escapeHtml(opts?.agentName)}</strong></div>` : ""}<div class="row"><span>Destinatario</span><strong>${escapeHtml(t.recipient_name)}</strong></div>${t.recipient_phone ? `<div class="row"><span>Teléfono</span><strong>${escapeHtml(t.recipient_phone)}</strong></div>` : ""}<div class="row"><span>Países</span><strong>${escapeHtml(t.origin_country || t.send_currency || "MX")} → ${escapeHtml(t.destination_country || t.receive_currency || "HT")}</strong></div><div class="row"><span>Método de pago</span><strong>${escapeHtml(paymentName)}</strong></div>${deliveryName ? `<div class="row"><span>Método de entrega</span><strong>${escapeHtml(deliveryName)}</strong></div>` : ""}<div class="row"><span>Monto enviado</span><strong>${escapeHtml(money(Number(t.total_send ?? t.amount_send), t.send_currency))}</strong></div><div class="row"><span>Monto a recibir</span><strong style="color:#02531C;font-size:16px;">${escapeHtml(money(Number(t.amount_receive), t.receive_currency))}</strong></div><p class="footer">Recibo informativo de Tcho-Tcho Digital Banking.</p><button class="btn-print" onclick="window.print()">Imprimir / Guardar como PDF</button></body></html>`,
  );
  w.document.close();
}
