import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { FileText, Smartphone, Trash2, UserCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useRealtimeInvalidate } from "@/hooks/useRealtimeInvalidate";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";
import { adminDeleteAllTopups, adminDeleteTopup } from "@/lib/dingconnect.functions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { money, paymentLabel, shortDate } from "@/lib/remesa";
import {
  formatPerformer,
  openTopupReceipt,
  TOPUP_STATUSES,
  TOPUP_STATUS_LABEL,
  TOPUP_STATUS_TONE,
  type TopupStatus,
} from "@/lib/topup-receipt";

const SUPER_ADMIN_ID = "cca63804-b4c1-4221-bbd3-82258545f228";

export function TopupsPanel() {
  const qc = useQueryClient();
  const { isSuperAdmin } = useAdminPermissions();
  useRealtimeInvalidate("topups", ["admin-topups"]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | TopupStatus>("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [deletingAll, setDeletingAll] = useState(false);
  const deleteTopupFn = useServerFn(adminDeleteTopup);
  const deleteAllTopupsFn = useServerFn(adminDeleteAllTopups);

  const { data, isLoading } = useQuery({
    queryKey: ["admin-topups", isSuperAdmin],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("topups")
        .select("*")
        .order("created_at", { ascending: false })
        .limit(200);
      if (error) throw error;
      const list = data ?? [];
      if (isSuperAdmin) return list;
      return list.filter((t) => t.user_id !== SUPER_ADMIN_ID);
    },
  });

  const { data: profiles } = useQuery({
    queryKey: ["admin-profiles"],
    queryFn: async () => (await supabase.from("profiles").select("id, full_name, phone")).data ?? [],
  });

  const profilesMap = useMemo(() => {
    return new Map((profiles ?? []).map((p) => [p.id, p]));
  }, [profiles]);

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data ?? []).filter((t) => {
      if (filter !== "all" && t.status !== filter) return false;
      if (!q) return true;

      const userProfile = t.user_id ? profilesMap.get(t.user_id) : null;
      const agentName = userProfile?.full_name || userProfile?.phone || "";

      return [
        t.reference,
        t.phone,
        t.operator,
        t.sku_code,
        t.provider_ref,
        t.country_code,
        t.origin_country,
        agentName,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [data, search, filter, profilesMap]);

  const change = async (id: string, status: TopupStatus) => {
    setBusy(id);
    const { error } = await supabase.rpc("admin_set_topup_status", {
      _topup_id: id,
      _status: status,
    });
    setBusy(null);
    if (error) {
      toast.error(error.message || "No se pudo actualizar la recarga");
      return;
    }
    toast.success("Recarga actualizada");
    qc.invalidateQueries({ queryKey: ["admin-topups"] });
  };

  const invalidateTopupQueries = () => {
    void qc.invalidateQueries({ queryKey: ["admin-topups"] });
    void qc.invalidateQueries({ queryKey: ["topups"] });
    void qc.invalidateQueries({ queryKey: ["agent-topups"] });
    void qc.invalidateQueries({ queryKey: ["history-topups"] });
    void qc.invalidateQueries({ queryKey: ["my-recent-topups"] });
  };

  const removeOne = async (id: string, reference: string) => {
    if (!window.confirm(`¿Eliminar permanentemente la recarga ${reference}?`)) return;
    setBusy(id);
    try {
      await deleteTopupFn({ data: { topupId: id } });
      toast.success(`Recarga ${reference} eliminada`);
      invalidateTopupQueries();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se pudo eliminar la recarga");
    } finally {
      setBusy(null);
    }
  };

  const removeAll = async () => {
    const count = (data ?? []).length;
    if (count === 0) return;
    if (
      !window.confirm(
        `¿Confirmas eliminar permanentemente TODAS las transacciones de recargas (${count})? Esta acción no se puede deshacer.`,
      )
    ) {
      return;
    }
    setDeletingAll(true);
    try {
      await deleteAllTopupsFn();
      toast.success("Todas las transacciones de recargas fueron eliminadas");
      invalidateTopupQueries();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se pudieron eliminar las recargas");
    } finally {
      setDeletingAll(false);
    }
  };

  const pending = (data ?? []).filter((t) => t.status === "pending").length;

  return (
    <Card>
      <CardHeader className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">Todas las recargas telefónicas</CardTitle>
          <div className="flex items-center gap-2">
            <Badge variant="secondary">{pending} pendientes</Badge>
            {isSuperAdmin && (data ?? []).length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={deletingAll}
                onClick={() => void removeAll()}
                className="gap-1.5 text-xs font-bold h-8 rounded-xl"
              >
                <Trash2 className="size-3.5" />
                {deletingAll ? "Eliminando..." : "Eliminar todas"}
              </Button>
            )}
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-[1fr_200px]">
          <Input
            placeholder="Buscar por referencia, teléfono, operador o nombre del agente..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <Select value={filter} onValueChange={(v) => setFilter(v as typeof filter)}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos los estados</SelectItem>
              {TOPUP_STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {TOPUP_STATUS_LABEL[s]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="space-y-2">
        {isLoading && <p className="text-sm text-muted-foreground">Cargando recargas…</p>}
        {!isLoading && rows.length === 0 && (
          <p className="text-sm text-muted-foreground">No hay recargas para este filtro.</p>
        )}
        {rows.map((t) => {
          const userProfile = t.user_id ? profilesMap.get(t.user_id) : null;
          const userName = userProfile?.full_name || userProfile?.phone || null;
          const performerLabel = formatPerformer(userProfile);
          const payAmount = Number(t.pay_amount ?? t.amount);
          const payCurrency = t.pay_currency || t.currency;
          const recvAmount = Number(t.amount);
          const recvCurrency = t.currency;
          const meta = ((t as any).provider_response || {}) as Record<string, any>;
          const originLabel = t.origin_country || meta["origin_country"] || payCurrency;
          const methodRaw = t.payment_method || meta["payment_method"] || "wallet";

          return (
            <div
              key={t.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 hover:bg-card/70 transition-colors"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="font-semibold text-sm flex items-center gap-1.5">
                    <Smartphone className="size-3.5 text-emerald-700 shrink-0" />
                    <span>
                      {t.operator || t.sku_code || "Operador"} · {t.phone}
                    </span>
                  </p>
                  {userName && (
                    <Badge className="bg-emerald-50 text-emerald-800 border-2 border-emerald-200 text-[11px] font-bold gap-1 py-0 px-2 shadow-2xs">
                      <UserCheck className="size-3 text-emerald-700" />
                      {methodRaw === "agent_wallet" ? "Agente" : "Usuario"}: {userName}
                    </Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">
                  {t.reference} · {originLabel} → {t.country_code || recvCurrency}{" "}
                  · {paymentLabel(methodRaw)} · {shortDate(t.created_at)}
                </p>
                {t.status_detail && (
                  <p className="text-xs text-muted-foreground">{t.status_detail}</p>
                )}
              </div>

              <div className="text-right">
                <p className="font-semibold">{money(payAmount, payCurrency)}</p>
                <p className="text-xs text-muted-foreground">
                  {money(recvAmount, recvCurrency)}
                </p>
              </div>

              <Badge
                className={TOPUP_STATUS_TONE[t.status] ?? TOPUP_STATUS_TONE["pending"]}
                variant="secondary"
              >
                {TOPUP_STATUS_LABEL[t.status] ?? t.status}
              </Badge>

              <Button
                size="sm"
                className="gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold shadow-xs hover:scale-105 active:scale-95 transition-all border border-emerald-500 text-xs px-3.5"
                onClick={() => openTopupReceipt(t, performerLabel)}
              >
                <FileText className="mr-1 size-4" />
                Generar recibo
              </Button>

              <Select
                value={t.status}
                disabled={busy === t.id}
                onValueChange={(v) => void change(t.id, v as TopupStatus)}
              >
                <SelectTrigger className="h-9 w-[170px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TOPUP_STATUSES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {TOPUP_STATUS_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>

              {isSuperAdmin && (
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={busy === t.id}
                  onClick={() => void removeOne(t.id, t.reference)}
                  className="gap-1.5 h-9 px-3 rounded-xl text-xs font-bold"
                  title={`Eliminar recarga ${t.reference}`}
                >
                  <Trash2 className="size-3.5" />
                  Eliminar
                </Button>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
