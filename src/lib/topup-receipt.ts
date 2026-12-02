import { toast } from "sonner";
import { money, paymentLabel, shortDate } from "@/lib/remesa";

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
  status_detail?: string | null;
};

/**
 * Abre una ventana de recibo imprimible/PDF para una recarga telefónica,
 * con el mismo diseño oficial que los recibos de envíos de dinero.
 */
export function openTopupReceipt(t: TopupReceiptInput, agentName?: string | null) {
  const w = window.open("", "_blank", "width=800,height=700");
  if (!w) {
    toast.error("Permite las ventanas emergentes para generar el recibo.");
    return;
  }

  const safe = (v: unknown) =>
    String(v ?? "").replace(
      /[&<>"]/g,
      (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] ?? ch,
    );

  const statusText = TOPUP_STATUS_LABEL[t.status] ?? t.status;
  const paymentName = paymentLabel(t.payment_method || "wallet");
  const payAmount = Number(t.pay_amount ?? t.amount ?? 0);
  const payCurrency = t.pay_currency || t.currency || "HTG";
  const recvAmount = Number(t.amount ?? 0);
  const recvCurrency = t.currency || "HTG";
  const originLabel = t.origin_country || payCurrency;
  const destLabel = t.country_code || recvCurrency;

  w.document.write(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Recibo ${safe(t.reference)}</title><style>body{font:15px -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;max-width:680px;margin:30px auto;padding:24px;color:#172033;background:#fff}.header{display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid #02531C;padding-bottom:16px;margin-bottom:20px}.logo{height:46px;max-width:200px;object-fit:contain}.ref-bar{background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:10px 14px;margin-bottom:20px;font-size:14px;color:#166534;display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px}.row{display:flex;justify-content:space-between;border-bottom:1px solid #eee;padding:12px 0;gap:12px}.row span{color:#64748b}.row strong{color:#0f172a;text-align:right}.footer{text-align:center;font-size:12px;color:#94a3b8;margin-top:24px}.btn-print{background:#02531C;color:#fff;border:none;padding:12px 24px;border-radius:8px;font-weight:bold;cursor:pointer;font-size:15px;width:100%;margin-top:24px}.btn-print:hover{background:#014116}@media print{.btn-print{display:none}body{margin:0;padding:0}}</style></head><body><div class="header"><img src="${window.location.origin}/logo.png" alt="Tcho-Tcho" class="logo" onerror="this.style.display='none';document.getElementById('logo-fallback').style.display='block';" /><h1 id="logo-fallback" style="display:none;color:#02531C;margin:0;font-size:24px;">TCHO-TCHO</h1><div style="text-align:right;"><h2 style="margin:0;color:#02531C;font-size:18px;">Recibo de recarga</h2><span style="font-size:12px;color:#64748b;">Tcho-Tcho Digital Banking</span></div></div><div class="ref-bar"><span>Referencia: <strong>${safe(t.reference)}</strong></span><span>Fecha: ${safe(shortDate(t.created_at))}</span></div><div class="row"><span>Estado</span><strong style="color:#02531C;">${safe(statusText)}</strong></div>${agentName ? `<div class="row"><span>Agente / Usuario</span><strong style="color:#02531C;">${safe(agentName)}</strong></div>` : ""}<div class="row"><span>Operador</span><strong>${safe(t.operator || t.sku_code || "Telefonía")}</strong></div><div class="row"><span>Número recargado</span><strong>${safe(t.phone)}</strong></div><div class="row"><span>Países</span><strong>${safe(originLabel)} → ${safe(destLabel)}</strong></div><div class="row"><span>Método de pago</span><strong>${safe(paymentName)}</strong></div><div class="row"><span>Monto pagado</span><strong>${safe(money(payAmount, payCurrency))}</strong></div><div class="row"><span>Monto recibido</span><strong style="color:#02531C;font-size:16px;">${safe(money(recvAmount, recvCurrency))}</strong></div>${t.provider_ref ? `<div class="row"><span>Ref. proveedor</span><strong>${safe(t.provider_ref)}</strong></div>` : ""}${t.status_detail ? `<div class="row"><span>Detalle</span><strong>${safe(t.status_detail)}</strong></div>` : ""}<p class="footer">Recibo informativo de Tcho-Tcho Digital Banking.</p><button class="btn-print" onclick="window.print()">Imprimir / Guardar como PDF</button></body></html>`,
  );
  w.document.close();
}
