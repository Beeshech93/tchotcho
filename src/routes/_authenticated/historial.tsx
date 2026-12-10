import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { ArrowLeft, Briefcase, FileText, Send, Smartphone } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useProfile } from "@/hooks/useProfile";
import { useRealtimeInvalidate } from "@/hooks/useRealtimeInvalidate";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money, paymentLabel, shortDate, STATUS_TONE, type TransferStatus } from "@/lib/remesa";
import {
  formatPerformer,
  openTopupReceipt,
  TOPUP_STATUS_LABEL,
  TOPUP_STATUS_TONE,
} from "@/lib/topup-receipt";
import { useI18n } from "@/lib/i18n";

export const Route = createFileRoute("/_authenticated/historial")({
  head: () => ({
    meta: [
      { title: "Historial de transacciones — Tcho-Tcho" },
      {
        name: "description",
        content: "Consulta todos tus envíos de dinero y recargas telefónicas y su estado.",
      },
      { property: "og:title", content: "Historial de transacciones — Tcho-Tcho" },
      { property: "og:description", content: "Todos tus envíos, recargas y su estado actual." },
    ],
  }),
  component: Historial,
});

type HistoryFilter = "all" | "transfers" | "topups";

function Historial() {
  const { user, profile } = useProfile();
  const { t } = useI18n();
  const [q, setQ] = useState("");
  const [typeFilter, setTypeFilter] = useState<HistoryFilter>("all");

  useRealtimeInvalidate("transfers", ["history", user?.id]);
  useRealtimeInvalidate("topups", ["history-topups", user?.id]);

  const STATUS_LABEL: Record<TransferStatus, string> = {
    created: t("history.status_created"),
    awaiting_payment: t("history.status_awaiting_payment"),
    paid: t("history.status_paid"),
    processing: t("history.status_processing"),
    ready_for_pickup: t("history.status_ready_for_pickup"),
    completed: t("history.status_completed"),
    cancelled: t("history.status_cancelled"),
  };

  const { data: transfersData } = useQuery({
    queryKey: ["history", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase
        .from("transfers")
        .select("*")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const { data: topupsData } = useQuery({
    queryKey: ["history-topups", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase
        .from("topups")
        .select("*")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false });
      return data ?? [];
    },
  });

  const term = q.trim().toLowerCase();

  const transferItems = useMemo(
    () =>
      (transfersData ?? []).map((tr) => ({
        kind: "transfer" as const,
        id: tr.id,
        created_at: tr.created_at,
        raw: tr,
      })),
    [transfersData],
  );

  const topupItems = useMemo(
    () =>
      (topupsData ?? []).map((tp) => ({
        kind: "topup" as const,
        id: tp.id,
        created_at: tp.created_at,
        raw: tp,
      })),
    [topupsData],
  );

  const rows = useMemo(() => {
    const combined =
      typeFilter === "transfers"
        ? transferItems
        : typeFilter === "topups"
          ? topupItems
          : [...transferItems, ...topupItems];

    return combined
      .filter((item) => {
        if (!term) return true;
        if (item.kind === "transfer") {
          const tr = item.raw;
          return [tr.recipient_name, tr.reference, tr.recipient_city, tr.recipient_phone]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(term));
        }
        const tp = item.raw;
        return [tp.operator, tp.phone, tp.reference, tp.sku_code, tp.country_code]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(term));
      })
      .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }, [transferItems, topupItems, typeFilter, term]);

  const totalCount = transferItems.length + topupItems.length;
  const userName = formatPerformer(profile, user?.email);

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div className="flex items-center gap-2">
        <Button
          asChild
          variant="ghost"
          size="icon"
          className="shrink-0"
          aria-label="Volver al inicio"
        >
          <Link to="/dashboard">
            <ArrowLeft className="size-5" />
          </Link>
        </Button>
        <h1 className="text-2xl font-bold">{t("history.title")}</h1>
      </div>

      {user?.role === "agent" && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-2xl bg-emerald-50/90 border-2 border-emerald-200 text-emerald-950 shadow-2xs">
          <div className="flex items-center gap-3">
            <div className="size-10 rounded-xl bg-emerald-100 text-emerald-700 border-2 border-emerald-200 grid place-items-center shrink-0">
              <Briefcase className="size-5" />
            </div>
            <div>
              <p className="text-sm font-black text-slate-900">¿Eres Agente de Tcho-Tcho?</p>
              <p className="text-xs text-slate-600 font-medium">
                Tus cobros en efectivo, envíos de remesas, recargas telefónicas y movimientos de
                saldo están unificados en tu Panel de Agente.
              </p>
            </div>
          </div>
          <Button
            asChild
            size="sm"
            className="shrink-0 bg-emerald-600 hover:bg-emerald-700 text-white font-black shadow-xs rounded-xl"
          >
            <Link to="/agente">Ir a mi Panel de Agente</Link>
          </Button>
        </div>
      )}

      {/* Filtros por tipo: Todos / Envíos / Recargas */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={typeFilter === "all" ? "default" : "outline"}
          className="rounded-xl font-bold text-xs"
          onClick={() => setTypeFilter("all")}
        >
          Todos ({totalCount})
        </Button>
        <Button
          type="button"
          size="sm"
          variant={typeFilter === "transfers" ? "default" : "outline"}
          className="rounded-xl font-bold text-xs gap-1.5"
          onClick={() => setTypeFilter("transfers")}
        >
          <Send className="size-3.5" />
          Envíos de dinero ({transferItems.length})
        </Button>
        <Button
          type="button"
          size="sm"
          variant={typeFilter === "topups" ? "default" : "outline"}
          className="rounded-xl font-bold text-xs gap-1.5"
          onClick={() => setTypeFilter("topups")}
        >
          <Smartphone className="size-3.5" />
          Recargas ({topupItems.length})
        </Button>
      </div>

      <Input
        placeholder="Buscar por destinatario, teléfono, operador o referencia..."
        value={q}
        onChange={(e) => setQ(e.target.value)}
        maxLength={60}
      />

      {rows.length === 0 && (
        <p className="py-10 text-center text-sm text-muted-foreground">{t("history.no_results")}</p>
      )}

      <div className="space-y-2">
        {rows.map((item) => {
          if (item.kind === "transfer") {
            const tr = item.raw;
            return (
              <Link
                key={`tr-${tr.id}`}
                to="/transferencia/$id"
                params={{ id: tr.id }}
                className="block"
              >
                <Card className="transition-colors hover:bg-secondary">
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <Send className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="font-medium truncate">{tr.recipient_name}</p>
                          <Badge
                            variant="outline"
                            className="text-[10px] font-bold bg-emerald-50 text-emerald-800 border-emerald-200"
                          >
                            Envío
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground truncate">
                          {tr.reference} · {tr.origin_country} → {tr.destination_country} ·{" "}
                          {tr.recipient_city} · {shortDate(tr.created_at)}
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 ml-auto">
                      <div className="text-right">
                        <p className="font-semibold">
                          {money(Number(tr.amount_send), tr.send_currency)}
                        </p>
                        <p className="text-xs text-muted-foreground">
                          {money(Number(tr.amount_receive), tr.receive_currency)}
                        </p>
                      </div>
                      <Badge
                        className={STATUS_TONE[tr.status as TransferStatus]}
                        variant="secondary"
                      >
                        {STATUS_LABEL[tr.status as TransferStatus]}
                      </Badge>
                    </div>
                  </CardContent>
                </Card>
              </Link>
            );
          }

          const tp = item.raw;
          const payAmount = Number(tp.pay_amount ?? tp.amount);
          const payCurrency = tp.pay_currency || tp.currency;
          const recvAmount = Number(tp.amount);
          const recvCurrency = tp.currency;
          const tpMeta = ((tp as any).provider_response || {}) as Record<string, any>;
          const tpOrigin = tp.origin_country || tpMeta["origin_country"] || payCurrency;
          const tpMethod = tp.payment_method || tpMeta["payment_method"] || "wallet";

          return (
            <Card key={`tp-${tp.id}`} className="transition-colors hover:bg-secondary/60">
              <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="grid size-10 shrink-0 place-items-center rounded-xl bg-cyan-50 text-cyan-800 border border-cyan-200">
                    <Smartphone className="size-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium truncate">
                        {tp.operator || tp.sku_code || "Recarga"} · {tp.phone}
                      </p>
                      <Badge
                        variant="outline"
                        className="text-[10px] font-bold bg-cyan-50 text-cyan-800 border-cyan-200"
                      >
                        Recarga
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground truncate">
                      {tp.reference} · {tpOrigin} →{" "}
                      {tp.country_code || recvCurrency} · {paymentLabel(tpMethod)}{" "}
                      · {shortDate(tp.created_at)}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-3 ml-auto">
                  <div className="text-right">
                    <p className="font-semibold">{money(payAmount, payCurrency)}</p>
                    <p className="text-xs text-muted-foreground">
                      {money(recvAmount, recvCurrency)}
                    </p>
                  </div>
                  <Badge
                    className={TOPUP_STATUS_TONE[tp.status] ?? TOPUP_STATUS_TONE["pending"]}
                    variant="secondary"
                  >
                    {TOPUP_STATUS_LABEL[tp.status] ?? tp.status}
                  </Badge>
                  <Button
                    type="button"
                    size="sm"
                    className="gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold shadow-xs text-xs px-3"
                    onClick={() => openTopupReceipt(tp, userName)}
                  >
                    <FileText className="size-3.5" />
                    Generar recibo
                  </Button>
                </div>
              </CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
