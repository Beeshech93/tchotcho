import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import {
  PlugZap,
  Wallet,
  RefreshCw,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  ShieldCheck,
  Coins,
} from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  bazikSaveCredentials,
  bazikStatus,
  bazikTestAuth,
  bazikSyncBalance,
} from "@/lib/bazik.functions";
import { useAdminPermissions } from "@/hooks/useAdminPermissions";

const CRED_KEYS = [
  "BAZIK_BASE_URL",
  "BAZIK_USER_ID",
  "BAZIK_SECRET_KEY",
  "BAZIK_WEBHOOK_SECRET",
  "BAZIK_ENVIRONMENT",
] as const;
type CredKey = (typeof CRED_KEYS)[number];

const EMPTY: Record<CredKey, string> = {
  BAZIK_BASE_URL: "https://api.bazik.io",
  BAZIK_USER_ID: "",
  BAZIK_SECRET_KEY: "",
  BAZIK_WEBHOOK_SECRET: "",
  BAZIK_ENVIRONMENT: "production",
};

export function BazikPanel() {
  const { isSuperAdmin } = useAdminPermissions();
  const status = useServerFn(bazikStatus);
  const testAuth = useServerFn(bazikTestAuth);
  const saveCreds = useServerFn(bazikSaveCredentials);
  const syncBalance = useServerFn(bazikSyncBalance);
  const queryClient = useQueryClient();

  const [manualAmount, setManualAmount] = useState("");
  const [showManualInput, setShowManualInput] = useState(false);

  const {
    data: info,
    error: statusError,
    refetch,
    isFetching,
  } = useQuery({
    queryKey: ["bazik_status"],
    queryFn: () => status(),
    retry: false,
  });

  const [creds, setCreds] = useState<Record<CredKey, string>>(EMPTY);
  const setCred = (k: CredKey, v: string) => setCreds((p) => ({ ...p, [k]: v }));

  const saveMut = useMutation({
    mutationFn: () => {
      const payload: Partial<Record<CredKey, string>> = {};
      for (const k of CRED_KEYS) if (creds[k].trim()) payload[k] = creds[k].trim();
      if (Object.keys(payload).length === 0) throw new Error("Nada para guardar");
      return saveCreds({ data: payload });
    },
    onSuccess: () => {
      toast.success("Credenciales guardadas");
      setCreds(EMPTY);
      void queryClient.invalidateQueries({ queryKey: ["bazik_status"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const testMut = useMutation({
    mutationFn: () => testAuth(),
    onSuccess: (r) => {
      if (r.ok) toast.success("Autenticación con Bazik exitosa");
      else toast.error(r.error);
      void queryClient.invalidateQueries({ queryKey: ["bazik_status"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const syncMut = useMutation({
    mutationFn: async (amount?: number) => {
      return syncBalance({ data: amount !== undefined ? { manualBalance: amount } : undefined });
    },
    onSuccess: (res) => {
      toast.success(res.message);
      setManualAmount("");
      setShowManualInput(false);
      void queryClient.invalidateQueries({ queryKey: ["bazik_status"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-users-list"] });
      void queryClient.invalidateQueries({ queryKey: ["wallets"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-transfers"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const handleSyncAutomatic = () => {
    syncMut.mutate(undefined);
  };

  const handleSyncManual = () => {
    const parsed = parseFloat(manualAmount.replace(/,/g, ""));
    if (isNaN(parsed) || parsed < 0) {
      toast.error("Ingresa un monto válido");
      return;
    }
    syncMut.mutate(parsed);
  };

  const currentBazikBalance =
    isSuperAdmin && info?.canViewBalance !== false ? (info?.balance ?? null) : null;
  const adminWalletBalance =
    isSuperAdmin && info?.canViewBalance !== false
      ? info?.adminWalletBalance && info.adminWalletBalance > 0
        ? info.adminWalletBalance
        : info?.balance ?? 0
      : 0;

  return (
    <div className="space-y-4">
      {/* TARJETA DESTACADA: SALDO Y CONEXIÓN OPERATIVA DE BAZIK */}
      <Card className="border-2 border-emerald-300 bg-gradient-to-br from-emerald-50/80 via-white to-emerald-50/30 shadow-sm rounded-2xl overflow-hidden">
        <CardHeader className="pb-3 border-b border-emerald-100 bg-emerald-50/50">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <CardTitle className="text-lg font-black text-emerald-950 flex items-center gap-2">
                <Coins className="size-5 text-emerald-600" />
                Saldo y Conexión Operativa de Bazik
              </CardTitle>
              <CardDescription className="text-xs text-emerald-800/80 font-medium mt-0.5">
                Consulta el saldo operativo en tu cuenta de Bazik utilizado para procesar las entregas automáticas a MonCash y NatCash.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => void refetch()}
                disabled={isFetching}
                className="gap-1.5 h-8 text-xs font-bold border-emerald-300 text-emerald-800 hover:bg-emerald-100"
              >
                <RefreshCw className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />
                Actualizar
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent className="p-5 space-y-5">
          {/* Alertas de Estado Informativas */}
          {!info?.configured && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-900 flex items-start gap-2.5">
              <span className="text-base">⚠️</span>
              <div className="space-y-1">
                <p className="font-bold">Credenciales de Bazik aún no configuradas</p>
                <p className="text-amber-800 text-[11px]">
                  Para ver tu saldo real de Bazik en vivo y habilitar las entregas automáticas vía API, ingresa tu <strong>User ID</strong> y <strong>Secret Key</strong> en el formulario <em>"Configurar Credenciales de Bazik"</em> más abajo y haz clic en <strong>Guardar credenciales</strong>.
                </p>
              </div>
            </div>
          )}

          {info?.configured && !info?.authOk && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 p-3.5 text-xs text-rose-900 flex items-start gap-2.5">
              <span className="text-base">❌</span>
              <div className="space-y-1">
                <p className="font-bold">Error de autenticación con Bazik</p>
                <p className="text-rose-800 text-[11px]">
                  {info.authError ?? "Bazik rechazó las credenciales. Verifica que el User ID y la Secret Key correspondan a tu cuenta activa en Bazik.io."}
                </p>
              </div>
            </div>
          )}

          {info?.configured && info?.authOk && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 text-xs text-emerald-950 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2">
                <ShieldCheck className="size-4 text-emerald-600 shrink-0" />
                <p className="font-bold text-emerald-900 text-xs">
                  Conexión en vivo con Bazik activa y autenticada correctamente.
                </p>
              </div>
              {isSuperAdmin && (
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => syncMut.mutate(undefined)}
                    disabled={syncMut.isPending}
                    className="h-7 text-[11px] font-bold border-emerald-400 text-emerald-900 hover:bg-emerald-100 gap-1.5"
                  >
                    <RefreshCw className={`size-3 ${syncMut.isPending ? "animate-spin" : ""}`} />
                    {syncMut.isPending ? "Sincronizando..." : "Sincronizar Saldo Bazik"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowManualInput(!showManualInput)}
                    className="h-7 text-[11px] text-emerald-800 hover:bg-emerald-100"
                  >
                    {showManualInput ? "Ocultar" : "Ajuste manual"}
                  </Button>
                </div>
              )}
            </div>
          )}

          <div
            className={`grid gap-4 sm:grid-cols-2 ${isSuperAdmin ? "lg:grid-cols-3" : "lg:grid-cols-1"}`}
          >
            {/* Balance en Bazik (solo Super Admin) */}
            {isSuperAdmin && (
              <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-2xs">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  SALDO REPORTADO EN BAZIK
                </span>
                <p className="mt-1 text-2xl font-black text-emerald-700">
                  {currentBazikBalance !== null
                    ? `${currentBazikBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })} HTG`
                    : info?.configured
                      ? "Consultando..."
                      : "Sin configurar"}
                </p>
                <p className="mt-1 text-[11px] text-slate-500 flex items-center gap-1">
                  <Clock className="size-3" />
                  Fondos disponibles en Bazik.io para envíos
                </p>
              </div>
            )}

            {/* Estado de la conexión */}
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                ESTADO DE LA CONEXIÓN
              </span>
              <p className="mt-1 text-2xl font-black text-slate-800">
                {!info?.configured ? "Pendiente" : info.authOk ? "Conectado" : "Error"}
              </p>
              <p className="mt-1 text-[11px] text-slate-500 flex items-center gap-1">
                <ShieldCheck className="size-3" />
                API de MonCash y NatCash
              </p>
            </div>

            {/* Billetera Admin HTG (solo Super Admin) */}
            {isSuperAdmin && (
              <div className="rounded-xl border border-emerald-200 bg-white p-4 shadow-2xs">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  BILLETERA ADMIN (HTG)
                </span>
                <p className="mt-1 text-2xl font-black text-slate-900">
                  {`${adminWalletBalance.toLocaleString("en-US", { minimumFractionDigits: 2 })} HTG`}
                </p>
                <p className="mt-1 text-[11px] text-slate-500 flex items-center gap-1">
                  <Wallet className="size-3" />
                  Sincronizado con el saldo API de Bazik
                </p>
              </div>
            )}
          </div>

          {/* Formulario de Sincronización Manual de Saldo (solo Super Admin) */}
          {isSuperAdmin && showManualInput && (
            <div className="rounded-xl border border-emerald-300 bg-emerald-50/50 p-3.5 space-y-2">
              <p className="text-xs font-bold text-emerald-950">
                Registrar saldo operativo de Bazik manualmente:
              </p>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  step="any"
                  placeholder="Monto en HTG (ej: 50000)"
                  value={manualAmount}
                  onChange={(e) => setManualAmount(e.target.value)}
                  className="h-8 text-xs max-w-xs bg-white"
                />
                <Button
                  size="sm"
                  onClick={handleSyncManual}
                  disabled={syncMut.isPending || !manualAmount}
                  className="h-8 text-xs bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
                >
                  Guardar saldo Bazik
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* DETALLES DE CONEXIÓN Y CREDENCIALES */}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <PlugZap className="size-4 text-emerald-600" /> Conexión con Bazik
              <Badge variant={info?.configured ? "secondary" : "destructive"}>
                {statusError ? "Sin datos" : info?.configured ? "Configurado" : "Sin configurar"}
              </Badge>
              {info?.configured ? (
                <Badge variant={info.authOk ? "default" : "destructive"}>
                  {info.authOk ? "Autenticación OK" : "Error de autenticación"}
                </Badge>
              ) : null}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {info?.baseUrl ? (
              <p className="text-xs text-muted-foreground">
                {info.baseUrl} · entorno: {info.environment}
              </p>
            ) : null}
            {statusError ? (
              <p className="text-xs text-destructive">
                No se pudo cargar el estado:{" "}
                {statusError instanceof Error ? statusError.message : "Error de conexión"}.{" "}
                <button className="underline" onClick={() => void refetch()}>
                  Reintentar
                </button>
              </p>
            ) : null}
            {info?.authError ? (
              <p className="text-xs text-destructive">
                {info.authError} Revisa que el User ID y la Secret Key sean los actuales de tu cuenta
                Bazik.
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              MonCash y NatCash · máx. 75,000 HTG por transacción · límite 100 req/min.
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={testMut.isPending || !info?.configured}
              onClick={() => testMut.mutate()}
            >
              Probar autenticación
            </Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Credenciales</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="bazik-url">URL base de la API</Label>
              <Input
                id="bazik-url"
                placeholder={info?.baseUrl ?? "https://api.bazik.io"}
                value={creds.BAZIK_BASE_URL}
                onChange={(e) => setCred("BAZIK_BASE_URL", e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bazik-userid">User ID</Label>
              <Input
                id="bazik-userid"
                type="password"
                placeholder="userID de Bazik"
                value={creds.BAZIK_USER_ID}
                onChange={(e) => setCred("BAZIK_USER_ID", e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bazik-secret">Secret Key</Label>
              <Input
                id="bazik-secret"
                type="password"
                placeholder="secretKey de Bazik"
                value={creds.BAZIK_SECRET_KEY}
                onChange={(e) => setCred("BAZIK_SECRET_KEY", e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bazik-webhook">Webhook secret (opcional)</Label>
              <Input
                id="bazik-webhook"
                type="password"
                placeholder="Secreto para verificar webhooks"
                value={creds.BAZIK_WEBHOOK_SECRET}
                onChange={(e) => setCred("BAZIK_WEBHOOK_SECRET", e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bazik-env">Entorno</Label>
              <Select
                {...(creds.BAZIK_ENVIRONMENT ? { value: creds.BAZIK_ENVIRONMENT } : {})}
                onValueChange={(v) => setCred("BAZIK_ENVIRONMENT", v)}
              >
                <SelectTrigger id="bazik-env">
                  <SelectValue placeholder={info?.environment ?? "production"} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="sandbox">Sandbox</SelectItem>
                  <SelectItem value="production">Producción</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <Button
              size="sm"
              disabled={saveMut.isPending}
              onClick={() => saveMut.mutate()}
              className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold"
            >
              Guardar credenciales
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
