import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  CheckCircle2,
  Clock,
  Copy,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import { useRealtimeInvalidate } from "@/hooks/useRealtimeInvalidate";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { shortDate } from "@/lib/remesa";
import {
  generateSecuritySweepSecret,
  getSecurityDashboardState,
  runSecuritySweepNow,
} from "@/lib/security.functions";

const SEVERITY_TONE: Record<string, string> = {
  info: "bg-muted text-muted-foreground",
  warning: "bg-warning/15 text-warning",
  critical: "bg-destructive/15 text-destructive",
};

export function SecurityPanel() {
  useRealtimeInvalidate("security_events", ["security-dashboard"]);
  const qc = useQueryClient();
  const fetchDashboard = useServerFn(getSecurityDashboardState);
  const triggerSweep = useServerFn(runSecuritySweepNow);
  const genSecretFn = useServerFn(generateSecuritySweepSecret);

  const [sweeping, setSweeping] = useState(false);
  const [generatingSecret, setGeneratingSecret] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<string | null>(null);

  const { data: state, isLoading } = useQuery({
    queryKey: ["security-dashboard"],
    queryFn: () => fetchDashboard(),
  });

  const handleRunSweep = async () => {
    setSweeping(true);
    try {
      const res = await triggerSweep();
      toast.success(
        res.purgedUsers.length > 0 ||
          res.purgedTransfers > 0 ||
          res.purgedTopups > 0 ||
          res.purgedKycs > 0
          ? `Limpieza completada: ${res.purgedUsers.length} cuenta(s), ${res.purgedTransfers} envío(s), ${res.purgedTopups} recarga(s) y ${res.purgedKycs} KYC eliminados.`
          : `Sistema limpio: ${res.scannedUsers} cuentas auditadas sin intrusos.`,
      );
      await qc.invalidateQueries({ queryKey: ["security-dashboard"] });
      await qc.invalidateQueries({ queryKey: ["admin-users"] });
      await qc.invalidateQueries({ queryKey: ["admin-transfers"] });
      await qc.invalidateQueries({ queryKey: ["admin-topups"] });
      await qc.invalidateQueries({ queryKey: ["admin-kyc"] });
    } catch (err: any) {
      toast.error(err?.message || "No se pudo ejecutar la limpieza de seguridad.");
    } finally {
      setSweeping(false);
    }
  };

  const handleGenerateSecret = async () => {
    setGeneratingSecret(true);
    try {
      const res = await genSecretFn();
      setRevealedSecret(res.secret);
      toast.success("Secreto de cron generado. Cópialo ahora si configuras un monitor externo.");
      await qc.invalidateQueries({ queryKey: ["security-dashboard"] });
    } catch (err: any) {
      toast.error(err?.message || "No se pudo generar el secreto.");
    } finally {
      setGeneratingSecret(false);
    }
  };

  const sweepUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/api/public/security/sweep`
      : "/api/public/security/sweep";
  const events = state?.events ?? [];
  const lastResult = state?.lastResult;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="size-4 text-emerald-600" /> Barrido automático cada 30 minutos
            </CardTitle>
            <p className="mt-1 text-xs text-muted-foreground">
              Detecta y elimina automáticamente cuentas con correos falsos/desechables, KYC
              auto-aprobados, metadata alterada y transferencias o recargas manipuladas.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              onClick={handleRunSweep}
              disabled={sweeping}
              className="gap-1.5"
            >
              {sweeping ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
              {sweeping ? "Analizando..." : "Limpiar sospechosos ahora"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={handleGenerateSecret}
              disabled={generatingSecret}
              className="gap-1.5"
            >
              <KeyRound className="size-3.5" />
              {state?.hasCronSecret ? "Regenerar secreto Cron" : "Generar secreto Cron"}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 text-xs">
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="rounded-lg border bg-muted/30 p-3">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <Clock className="size-3.5" /> Último escaneo
              </div>
              <p className="mt-1 font-medium">
                {state?.lastSweepAt ? shortDate(state.lastSweepAt) : "Pendiente de primera ejecución"}
              </p>
            </div>
            <div className="rounded-lg border bg-muted/30 p-3">
              <div className="flex items-center gap-1.5 text-muted-foreground">
                <CheckCircle2 className="size-3.5" /> Resultado
              </div>
              <p className="mt-1 font-medium">
                {lastResult
                  ? `${lastResult.scannedUsers ?? 0} usuarios · ${lastResult.purgedUsersCount ?? 0} intrusos eliminados`
                  : "Sin datos aún"}
              </p>
            </div>
            <div className="rounded-lg border bg-muted/30 p-3">
              <div className="text-muted-foreground">Endpoint Cron (cada 30 min)</div>
              <div className="mt-1 flex items-center gap-1.5">
                <code className="truncate font-mono text-[11px]">{sweepUrl}</code>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-6 shrink-0"
                  onClick={() => {
                    navigator.clipboard.writeText(sweepUrl);
                    toast.success("URL de barrido copiada");
                  }}
                >
                  <Copy className="size-3" />
                </Button>
              </div>
            </div>
          </div>

          {revealedSecret && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <p className="font-semibold text-amber-800 dark:text-amber-200">
                Nuevo secreto `SECURITY_SWEEP_SECRET` (guárdalo como `CRON_SECRET` o header `x-cron-secret`):
              </p>
              <div className="mt-1.5 flex items-center justify-between gap-2">
                <code className="break-all font-mono text-[11px]">{revealedSecret}</code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 gap-1 text-[11px]"
                  onClick={() => {
                    navigator.clipboard.writeText(revealedSecret);
                    toast.success("Secreto copiado");
                  }}
                >
                  <Copy className="size-3" /> Copiar
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="size-4" /> Eventos de seguridad
          </CardTitle>
          <p className="text-xs text-muted-foreground">
            Firmas de webhook inválidas, intentos de auto-aprobar KYC y resultados de limpiezas
            automáticas. Configura un correo de alertas en la pestaña Correo para recibir avisos en
            tiempo real.
          </p>
        </CardHeader>
        <CardContent className="space-y-2">
          {isLoading && (
            <p className="py-4 text-center text-xs text-muted-foreground">Cargando eventos...</p>
          )}
          {!isLoading && events.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Sin eventos de seguridad registrados.
            </p>
          )}
          {events.map((e: any) => (
            <div key={e.id} className="flex items-start justify-between gap-3 rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">{e.event_type}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{shortDate(e.created_at)}</p>
                {e.detail && Object.keys(e.detail as object).length > 0 && (
                  <pre className="mt-1.5 max-w-md overflow-x-auto rounded bg-muted p-2 text-[11px]">
                    {JSON.stringify(e.detail, null, 2)}
                  </pre>
                )}
              </div>
              <Badge className={SEVERITY_TONE[e.severity] ?? ""} variant="secondary">
                {e.severity}
              </Badge>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
