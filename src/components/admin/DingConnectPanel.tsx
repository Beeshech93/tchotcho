import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { Copy, RefreshCw, Save, Smartphone, Wallet, Webhook } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { dingSaveCredentials, dingStatus, dingSyncBalance } from "@/lib/dingconnect.functions";

function CopyField({ label, value }: { label: string; value: string }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      <div className="flex gap-2">
        <Input readOnly value={value} className="font-mono text-xs" />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={`Copiar ${label}`}
          onClick={() => {
            void navigator.clipboard.writeText(value);
            toast.success("Copiado");
          }}
        >
          <Copy className="size-4" />
        </Button>
      </div>
    </div>
  );
}

const CRED_KEYS = [
  "DINGCONNECT_BASE_URL",
  "DINGCONNECT_API_KEY",
  "DINGCONNECT_WEBHOOK_SECRET",
] as const;
type CredKey = (typeof CRED_KEYS)[number];

const EMPTY: Record<CredKey, string> = {
  DINGCONNECT_BASE_URL: "",
  DINGCONNECT_API_KEY: "",
  DINGCONNECT_WEBHOOK_SECRET: "",
};

export function DingConnectPanel() {
  const status = useServerFn(dingStatus);
  const saveCreds = useServerFn(dingSaveCredentials);
  const syncBal = useServerFn(dingSyncBalance);
  const queryClient = useQueryClient();

  const { data: info, refetch, isFetching } = useQuery({
    queryKey: ["dingconnect_status"],
    queryFn: () => status(),
  });

  const [creds, setCreds] = useState<Record<CredKey, string>>(EMPTY);
  const setCred = (k: CredKey, v: string) => {
    const cleaned =
      k === "DINGCONNECT_API_KEY" || k === "DINGCONNECT_WEBHOOK_SECRET"
        ? v.replace(/^api[_-]?key:\s*/i, "").replace(/^key:\s*/i, "").replace(/^bearer\s+/i, "").trim()
        : v.trim();
    setCreds((p) => ({ ...p, [k]: cleaned }));
  };

  const syncMut = useMutation({
    mutationFn: () => syncBal(),
    onSuccess: (res) => {
      toast.success(res.message);
      void queryClient.invalidateQueries({ queryKey: ["dingconnect_status"] });
      void queryClient.invalidateQueries({ queryKey: ["wallets"] });
      void queryClient.invalidateQueries({ queryKey: ["admin-users-list"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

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
      void queryClient.invalidateQueries({ queryKey: ["dingconnect_status"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const webhookUrl = `${origin}/api/public/dingconnect/webhook`;

  return (
    <div className="space-y-4">
      <Card className="border-2 border-cyan-300 bg-gradient-to-br from-cyan-50/70 via-white to-cyan-50/20 rounded-2xl">
        <CardHeader className="pb-3 border-b border-cyan-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2 text-lg font-black text-cyan-950">
                <Wallet className="size-5 text-cyan-700" />
                Saldo API de DingConnect en Billetera Admin
              </CardTitle>
              <CardDescription className="text-xs text-cyan-900/80">
                Sincroniza tu saldo real de DingConnect (USD y equivalente en HTG para recargas) hacia la billetera de los administradores.
              </CardDescription>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={isFetching}
                onClick={() => void refetch()}
                className="gap-1.5 h-8 text-xs font-bold"
              >
                <RefreshCw className={`size-3.5 ${isFetching ? "animate-spin" : ""}`} />
                Actualizar
              </Button>
              <Button
                size="sm"
                disabled={syncMut.isPending || !info?.hasApiKey}
                onClick={() => syncMut.mutate()}
                className="gap-1.5 h-8 text-xs font-bold bg-cyan-700 hover:bg-cyan-800 text-white"
              >
                <RefreshCw className={`size-3.5 ${syncMut.isPending ? "animate-spin" : ""}`} />
                {syncMut.isPending ? "Sincronizando..." : "Sincronizar Saldo a Admin"}
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-cyan-200 bg-white p-3.5">
            <span className="text-[11px] font-bold uppercase text-slate-500">SALDO EN DINGCONNECT API</span>
            <p className="mt-1 text-xl font-black text-cyan-800 font-mono">
              {info?.balanceUsd != null
                ? `${info.balanceUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })} ${info.balanceCurrency || "USD"}`
                : info?.hasApiKey
                  ? "Consultando..."
                  : "Sin configurar"}
            </p>
            {info?.balanceError && (
              <p className="text-[11px] text-rose-600 mt-1">{info.balanceError}</p>
            )}
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <span className="text-[11px] font-bold uppercase text-slate-500">BILLETERA ADMIN (USD)</span>
            <p className="mt-1 text-xl font-black text-slate-900 font-mono">
              {`${(info?.adminWalletUSD ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2 })} USD`}
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-3.5">
            <span className="text-[11px] font-bold uppercase text-slate-500">BILLETERA ADMIN RECARGAS</span>
            <p className="mt-1 text-xl font-black text-emerald-700 font-mono">
              {`${(info?.adminTopupWalletHTG ?? 0).toLocaleString("en-US", { minimumFractionDigits: 2 })} HTG`}
            </p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Webhook className="size-4" /> Webhook de DingConnect
            <Badge variant={info?.hasWebhookSecret ? "default" : "secondary"}>
              {info?.hasWebhookSecret ? "Verificación activa" : "Sin secreto"}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-sm text-muted-foreground">
            Pega esta URL en DingConnect → Webhooks / Notificaciones de transferencia. Las recargas
            se enlazan por <code>DistributorRef</code> (referencia <code>LR-TU-XXXXXXXX</code>).
          </p>
          <CopyField label="URL de notificaciones" value={webhookUrl} />
          <p className="text-xs text-muted-foreground">
            Enviar el secreto en la cabecera <code>x-webhook-secret</code>, o firmar el cuerpo con
            HMAC-SHA256 en <code>x-signature</code>.
          </p>
          <ul className="list-disc pl-5 text-sm text-muted-foreground">
            <li>
              Completed → recarga <strong>completada</strong>.
            </li>
            <li>
              Processing / Pending → <strong>en proceso</strong>.
            </li>
            <li>
              Failed o cancelada → <strong>fallida</strong> y se devuelve el saldo.
            </li>
            <li>El cliente recibe una notificación con cada cambio.</li>
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone className="size-4" /> Credenciales de recargas
            <Badge variant={info?.hasApiKey ? "default" : "secondary"}>
              {info?.hasApiKey ? "API Key cargada" : "Falta API Key"}
            </Badge>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="ding-url">URL base de la API</Label>
            <Input
              id="ding-url"
              placeholder="https://api.dingconnect.com/api/V1"
              value={creds.DINGCONNECT_BASE_URL}
              onChange={(e) => setCred("DINGCONNECT_BASE_URL", e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Usa la URL de la API, no la página web: https://api.dingconnect.com/api/V1.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ding-key">API Key</Label>
            <Input
              id="ding-key"
              type="password"
              placeholder="api_key de DingConnect"
              value={creds.DINGCONNECT_API_KEY}
              onChange={(e) => setCred("DINGCONNECT_API_KEY", e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ding-secret">Secreto del webhook</Label>
            <Input
              id="ding-secret"
              type="password"
              placeholder="Secreto compartido para verificar notificaciones"
              value={creds.DINGCONNECT_WEBHOOK_SECRET}
              onChange={(e) => setCred("DINGCONNECT_WEBHOOK_SECRET", e.target.value)}
            />
          </div>
          <Button onClick={() => saveMut.mutate()} disabled={saveMut.isPending} className="w-full">
            <Save className="mr-2 size-4" />
            {saveMut.isPending ? "Guardando..." : "Guardar credenciales"}
          </Button>
          <p className="text-xs text-muted-foreground">
            Los valores se guardan cifrados en el backend y nunca se muestran de vuelta.
          </p>
        </CardContent>
      </Card>
      </div>
    </div>
  );
}
