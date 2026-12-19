import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState, useMemo, useEffect } from "react";
import { toast } from "sonner";
import {
  ArrowLeft,
  XCircle,
  Banknote,
  PlusCircle,
  Search,
  CheckCircle2,
  Clock,
  Coins,
  ShieldCheck,
  Info,
  DollarSign,
  Send,
  Building,
  Wallet,
  Smartphone,
  RefreshCw,
  ArrowUpRight,
  ArrowDownLeft,
  Calendar,
  FileText,
  Sparkles,
  Users,
  UserPlus,
  TrendingUp,
  Trash2,
  Percent,
  Loader2,
} from "lucide-react";
import { KycRequiredGate } from "@/components/KycRequiredGate";
import { AddSubordinateAgentModal } from "@/components/agent/AddSubordinateAgentModal";
import { SuperAgentTransferModal } from "@/components/agent/SuperAgentTransferModal";
import {
  getMySubordinateAgents,
  getSubordinateTransactions,
  removeSubordinateAgent,
  type SubordinateAgentRecord,
} from "@/lib/super-agent.functions";
import { supabase } from "@/integrations/supabase/client";
import { useProfile } from "@/hooks/useProfile";
import { useI18n } from "@/lib/i18n";
import { useWallets } from "@/hooks/useWallet";
import { getCountryInfoFromPhone, getCurrencyFromPhone } from "@/lib/phone";
import { bazikStatus } from "@/lib/bazik.functions";
import {
  adminCancelTransfer,
  adminConfirmTransfer,
  adminSetTransferStatus,
  agentCreateCashTransfer,
  agentConfirmCashPayment,
} from "@/lib/transfers.functions";
import { dingCreateTopupCheckout, dingListProducts } from "@/lib/dingconnect.functions";
import { useCountries, useRate, useTopupRate, fallbackRate } from "@/hooks/useCorridors";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  STATUS_LABEL,
  STATUS_TONE,
  deliveryMethods,
  deliveryLabel,
  paymentLabel,
  citiesFor,
  quote,
  money,
  shortDate,
  type TransferStatus,
} from "@/lib/remesa";
import {
  formatPerformer,
  openTopupReceipt,
  openTransferReceipt,
  TOPUP_STATUS_LABEL,
  TOPUP_STATUS_TONE,
} from "@/lib/topup-receipt";

const ALL_STATUSES: TransferStatus[] = [
  "created",
  "awaiting_payment",
  "paid",
  "processing",
  "ready_for_pickup",
  "completed",
  "cancelled",
];

export const Route = createFileRoute("/_authenticated/agente")({
  head: () => ({
    meta: [
      { title: "Panel de Agente Independiente — Tcho-Tcho" },
      {
        name: "description",
        content: "Ventanilla de transacciones en efectivo y comisiones de agente.",
      },
      { property: "og:title", content: "Panel de Agente Independiente — Tcho-Tcho" },
      {
        property: "og:description",
        content: "Gestión autónoma de transacciones en efectivo y comisiones.",
      },
    ],
  }),
  beforeLoad: async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/auth" });
    return;
  },
  component: Agente,
});

function Agente() {
  const { user, profile, isAdmin, isSuperAgent, loading } = useProfile();
  const { t } = useI18n();
  const qc = useQueryClient();
  const confirmTransfer = useServerFn(adminConfirmTransfer);
  const setStatus = useServerFn(adminSetTransferStatus);
  const cancelTransfer = useServerFn(adminCancelTransfer);
  const createCashTransfer = useServerFn(agentCreateCashTransfer);
  const confirmCashByRef = useServerFn(agentConfirmCashPayment);
  const createTopupCheckout = useServerFn(dingCreateTopupCheckout);

  const userPhone = profile?.phone || user?.phone;
  const countryInfo = useMemo(
    () => getCountryInfoFromPhone(userPhone, profile?.country),
    [userPhone, profile?.country],
  );
  const agentCurrency = countryInfo.currency;

  const { data: countries } = useCountries();
  const { data: wallets } = useWallets();

  const myWallets = useMemo(
    () => (user?.id ? (wallets ?? []).filter((w) => w.user_id === user.id) : wallets ?? []),
    [wallets, user?.id],
  );

  const transfersWallet = useMemo(() => {
    const countryW = myWallets.find((w) => w.currency === agentCurrency);
    if (countryW) return countryW;
    if (countryInfo.code === "HT") {
      const htgW = myWallets.find((w) => w.currency === "HTG");
      if (htgW) return htgW;
    }
    return null;
  }, [myWallets, agentCurrency, countryInfo.code]);

  const activeTransfersCurrency = agentCurrency;
  const rawTransfersBalance = Number(transfersWallet?.balance) || 0;
  const transfersBalance = rawTransfersBalance;
  const topupsWallet = useMemo(
    () =>
      myWallets.find((w) => w.currency === `${agentCurrency}_RECARGAS`) ||
      (countryInfo.code === "HT" ? myWallets.find((w) => w.currency === "HTG_RECARGAS") : null),
    [myWallets, agentCurrency, countryInfo.code],
  );
  const topupsBalance = Number(topupsWallet?.balance) || 0;

  const otherWallets = useMemo(
    () =>
      myWallets.filter(
        (w) =>
          w.currency !== activeTransfersCurrency &&
          w.currency !== `${agentCurrency}_RECARGAS` &&
          (countryInfo.code === "HT" ? w.currency !== "HTG_RECARGAS" : true) &&
          Number(w.balance) > 0,
      ),
    [myWallets, activeTransfersCurrency, agentCurrency, countryInfo.code],
  );

  const transfersBalanceLabel = isAdmin
    ? "Ilimitado (Admin)"
    : `${transfersBalance.toLocaleString()} ${activeTransfersCurrency}`;
  const topupsBalanceLabel = isAdmin
    ? "Ilimitado (Admin)"
    : `${topupsBalance.toLocaleString()} ${agentCurrency}`;

  // Estados de control para modales
  const [openNewCashModal, setOpenNewCashModal] = useState(false);
  const [openClaimModal, setOpenClaimModal] = useState(false);
  const [openTopupModal, setOpenTopupModal] = useState(false);
  const [openAddAgentModal, setOpenAddAgentModal] = useState(false);
  const [openTransferModal, setOpenTransferModal] = useState(false);
  const [selectedAgentForTransfer, setSelectedAgentForTransfer] = useState<SubordinateAgentRecord | null>(null);
  const [claimReference, setClaimReference] = useState("");
  const [isClaiming, setIsClaiming] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Funciones de servidor para red de Super Agente
  const getSubAgents = useServerFn(getMySubordinateAgents);
  const getSubTxs = useServerFn(getSubordinateTransactions);
  const removeSubAgent = useServerFn(removeSubordinateAgent);

  const { data: subAgentsData, refetch: refetchSubAgents } = useQuery({
    queryKey: ["my-subordinate-agents"],
    queryFn: () => getSubAgents(),
    enabled: Boolean(isSuperAgent || isAdmin),
  });

  const { data: subTxsData, refetch: refetchSubTxs } = useQuery({
    queryKey: ["subordinate-transactions"],
    queryFn: () => getSubTxs(),
    enabled: Boolean(isSuperAgent || isAdmin),
  });

  const handleRemoveAgent = async (agentId: string, agentName: string) => {
    if (!confirm(`¿Estás seguro de desvincular a "${agentName}" de tu red de agentes?`)) return;
    try {
      await removeSubAgent({ data: { targetUserId: agentId } });
      toast.success("Agente desvinculado de tu red.");
      refetchSubAgents();
      refetchSubTxs();
    } catch (err: any) {
      toast.error(err?.message || "No se pudo desvincular al agente.");
    }
  };

  // Formulario de nueva recarga telefónica integrada en el panel
  const [topupPhone, setTopupPhone] = useState("");
  const [topupOperator, setTopupOperator] = useState("Digicel");
  const [topupAmount, setTopupAmount] = useState("100");
  const [isSubmittingTopup, setIsSubmittingTopup] = useState(false);

  const listDingProducts = useServerFn(dingListProducts);
  const { data: haitiProductsData } = useQuery({
    queryKey: ["ding_products", "HT"],
    queryFn: () => listDingProducts({ data: { countryCode: "HT" } }),
    staleTime: 60_000,
    enabled: Boolean(user?.id),
  });

  const { data: agentTopupRate } = useTopupRate(
    agentCurrency === "HTG" ? undefined : agentCurrency,
    agentCurrency === "HTG" ? undefined : "HTG",
  );
  const { data: agentCorridorHtgRate } = useRate(
    agentCurrency === "HTG" ? undefined : agentCurrency,
    agentCurrency === "HTG" ? undefined : "HTG",
  );

  const effectiveTopupRateToHtg = useMemo(() => {
    if (agentCurrency === "HTG") return 1;
    const tRate = Number(agentTopupRate?.rate ?? 0);
    if (tRate > 0) return tRate;
    const cRate = Number(agentCorridorHtgRate?.rate ?? 0);
    if (cRate > 0) return cRate;
    const fb = fallbackRate(agentCurrency, "HTG");
    return Number(fb?.rate ?? 0);
  }, [agentCurrency, agentTopupRate?.rate, agentCorridorHtgRate?.rate]);

  const activeTopupProduct = useMemo(() => {
    const items = haitiProductsData?.items ?? [];
    const opKey = topupOperator.toLowerCase();
    const opMatches = items.filter((p) => {
      const label = `${p.operator} ${p.skuCode} ${p.planName}`.toLowerCase();
      if (opKey === "digicel") return label.includes("digicel") || label.includes("_dc_");
      return label.includes("natcom") || label.includes("_nm_");
    });
    const variableProduct = opMatches.find(
      (p) =>
        p.minValue != null &&
        p.maxValue != null &&
        Number(p.maxValue) > Number(p.minValue),
    );
    return variableProduct ?? opMatches[0] ?? null;
  }, [haitiProductsData?.items, topupOperator]);

  const topupMinHtg = Number(
    activeTopupProduct?.minValue ?? (topupOperator === "Natcom" ? 242.7 : 526.87),
  );
  const topupMaxHtg = Number(
    activeTopupProduct?.maxValue ?? (topupOperator === "Natcom" ? 9999.16 : 9588.84),
  );
  const parsedTopupPayAmount = Number(topupAmount) || 0;
  const estimatedTopupHtg = useMemo(() => {
    if (parsedTopupPayAmount <= 0 || effectiveTopupRateToHtg <= 0) return 0;
    return Math.round(parsedTopupPayAmount * effectiveTopupRateToHtg * 100) / 100;
  }, [parsedTopupPayAmount, effectiveTopupRateToHtg]);
  const topupOutOfRange =
    parsedTopupPayAmount > 0 &&
    estimatedTopupHtg > 0 &&
    (estimatedTopupHtg < topupMinHtg || estimatedTopupHtg > topupMaxHtg);
  const suggestedMinPayAmount =
    effectiveTopupRateToHtg > 0 ? Math.ceil(topupMinHtg / effectiveTopupRateToHtg) : null;

  // Consultar recargas realizadas por este agente
  const { data: agentTopups, isLoading: isLoadingTopups } = useQuery({
    queryKey: ["agent-topups", user?.id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const { data } = await supabase
        .from("topups")
        .select("*")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false })
        .limit(100);
      return data ?? [];
    },
  });

  // Consultar movimientos de billetera de este agente
  const {
    data: agentWalletTxs,
    isLoading: isLoadingWalletTxs,
    refetch: refetchWalletTxs,
  } = useQuery({
    queryKey: ["agent-wallet-txs", user?.id],
    enabled: Boolean(user?.id),
    queryFn: async () => {
      const { data } = await supabase
        .from("wallet_transactions")
        .select("*")
        .eq("user_id", user!.id)
        .order("created_at", { ascending: false })
        .limit(100);
      return data ?? [];
    },
  });

  // Formulario de nueva transacción en efectivo (ventanilla)
  const [originCountry, setOriginCountry] = useState("DO");
  const [hasSetAgentOrigin, setHasSetAgentOrigin] = useState(false);
  const [destinationCountry] = useState("HT");
  const [recipientName, setRecipientName] = useState("");
  const [recipientPhone, setRecipientPhone] = useState("");
  const [recipientCity, setRecipientCity] = useState("Port-au-Prince");
  const [deliveryMethod, setDeliveryMethod] = useState("moncash");
  const [amountSend, setAmountSend] = useState("");
  const [note, setNote] = useState("");
  const [isSubmittingCash, setIsSubmittingCash] = useState(false);

  // Cotización en tiempo real para la ventanilla en efectivo
  const origins = useMemo(() => (countries ?? []).filter((c) => c.is_origin), [countries]);

  useEffect(() => {
    if (hasSetAgentOrigin || origins.length === 0) return;
    if (countryInfo.code && origins.some((c) => c.code === countryInfo.code)) {
      setOriginCountry(countryInfo.code);
      setHasSetAgentOrigin(true);
    }
  }, [origins, countryInfo.code, hasSetAgentOrigin]);

  const activeOrigin = useMemo(
    () => origins.find((c) => c.code === originCountry) ?? origins[0],
    [origins, originCountry],
  );
  const sendCur = activeOrigin?.currency ?? "DOP";
  const recvCur = "HTG";

  const { data: corridorRate } = useRate(sendCur, recvCur);
  const effectiveCfg =
    corridorRate && Number(corridorRate.rate) > 0
      ? corridorRate
      : (fallbackRate(sendCur, recvCur) ?? {
          rate: 2.2,
          fee_percent: 2.5,
          fee_fixed: 50,
          agent_commission_percent: 1.0,
        });

  const parsedAmount = Number(amountSend) || 0;
  const q = quote(parsedAmount, effectiveCfg);
  const requiredTransferAmount = activeTransfersCurrency === sendCur ? q.total : q.receives;
  const requiredTransferCurrency = activeTransfersCurrency === sendCur ? sendCur : recvCur;

  // Cada agente consulta de forma independiente sus transacciones y pendientes en efectivo
  const { data: transfers, isLoading } = useQuery({
    queryKey: ["agent-transfers", user?.id, isAdmin],
    queryFn: async () => {
      let query = supabase.from("transfers").select("*").order("created_at", { ascending: false });

      if (!isAdmin && user?.id) {
        // Un agente independiente ve sus propias operaciones y solicitudes en efectivo pendientes
        query = query.or(
          `agent_id.eq.${user.id},user_id.eq.${user.id},and(status.eq.awaiting_payment,payment_method.eq.cash_agent)`,
        );
      }

      const { data } = await query.limit(100);
      const rows = (data as Row[]) ?? [];
      if (user?.id === "cca63804-b4c1-4221-bbd3-82258545f228") return rows;
      return rows.filter(
        (t) =>
          t.user_id !== "cca63804-b4c1-4221-bbd3-82258545f228" &&
          (t as any).agent_id !== "cca63804-b4c1-4221-bbd3-82258545f228",
      );
    },
    enabled: Boolean(user?.id),
  });

  const advance = async (id: string, status: TransferStatus, message: string) => {
    try {
      const result = await confirmTransfer({ data: { transferId: id } });
      if (result.ok) {
        toast.success(result.message || message);
        qc.invalidateQueries({ queryKey: ["agent-transfers"] });
      } else {
        toast.error("No se pudo actualizar");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al procesar");
    }
  };

  const changeStage = async (id: string, status: TransferStatus) => {
    try {
      const result = await setStatus({ data: { transferId: id, status } });
      toast.success(result.message);
      qc.invalidateQueries({ queryKey: ["agent-transfers"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se pudo cambiar la etapa");
    }
  };

  const cancel = async (id: string, reason: string) => {
    try {
      const result = await cancelTransfer({
        data: { transferId: id, reason: reason || undefined },
      });
      toast.success(result.message);
      qc.invalidateQueries({ queryKey: ["agent-transfers"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se pudo cancelar");
    }
  };

  // Enviar nueva transacción en efectivo (ventanilla)
  const handleCreateCashTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (parsedAmount <= 0) {
      toast.error("Ingresa un monto en efectivo válido.");
      return;
    }
    if (!recipientName.trim()) {
      toast.error("Ingresa el nombre completo del destinatario.");
      return;
    }
    if (!recipientPhone.trim()) {
      toast.error("Ingresa el teléfono del destinatario.");
      return;
    }

    if (deliveryMethod === "moncash" && q.receives > 75000) {
      toast.error("MonCash permite un máximo de 75,000 HTG por transacción.");
      return;
    }
    if (deliveryMethod === "natcash") {
      if (q.receives < 3998 || q.receives > 75000) {
        toast.error("Natcom (NatCash): Min 3,998 HTG · Max 75,000 HTG per transaction · whole numbers only");
        return;
      }
      if (!Number.isInteger(q.receives)) {
        toast.error("Natcom (NatCash): Solo números enteros en HTG (whole numbers only). Ajusta el monto.");
        return;
      }
    }

    if (!isAdmin && (transfersBalance <= 0 || requiredTransferAmount > transfersBalance)) {
      toast.error(
        `Saldo insuficiente en tu Billetera de Envíos de Dinero. Tu saldo actual es de ${transfersBalance.toLocaleString()} ${activeTransfersCurrency} y esta operación requiere ${requiredTransferAmount.toLocaleString()} ${requiredTransferCurrency}. Sin saldo no puedes realizar envíos.`,
      );
      return;
    }

    setIsSubmittingCash(true);
    try {
      const res = await createCashTransfer({
        data: {
          originCountry,
          destinationCountry: "HT",
          recipientName: recipientName.trim(),
          recipientPhone: recipientPhone.trim(),
          recipientCity,
          deliveryMethod,
          amountSend: parsedAmount,
          note: note.trim() || undefined,
        },
      });

      if (res.ok) {
        toast.success(`¡Transacción ${res.reference} cobrada en efectivo exitosamente!`);
        setOpenNewCashModal(false);
        setRecipientName("");
        setRecipientPhone("");
        setAmountSend("");
        setNote("");
        qc.invalidateQueries({ queryKey: ["agent-transfers"] });
        qc.invalidateQueries({ queryKey: ["wallets"] });
        qc.invalidateQueries({ queryKey: ["agent-wallet-txs"] });
      }
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Error al registrar la transacción en efectivo",
      );
    } finally {
      setIsSubmittingCash(false);
    }
  };

  // Cobrar envío existente que un cliente generó con pago en efectivo
  const handleClaimByReference = async (e: React.FormEvent) => {
    e.preventDefault();
    const ref = claimReference.trim();
    if (!ref) {
      toast.error("Ingresa el código de referencia.");
      return;
    }

    setIsClaiming(true);
    try {
      const res = await confirmCashByRef({ data: { reference: ref } });
      if (res.ok) {
        toast.success(res.message);
        setClaimReference("");
        setOpenClaimModal(false);
        qc.invalidateQueries({ queryKey: ["agent-transfers"] });
        qc.invalidateQueries({ queryKey: ["wallets"] });
        qc.invalidateQueries({ queryKey: ["agent-wallet-txs"] });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "No se pudo cobrar la referencia");
    } finally {
      setIsClaiming(false);
    }
  };

  // Enviar recarga telefónica DingConnect directamente desde el panel
  const handleCreateTopup = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanPhone = topupPhone.trim().replace(/\s+/g, "");
    const formattedPhone = cleanPhone.startsWith("+")
      ? cleanPhone
      : cleanPhone.startsWith("509")
        ? `+${cleanPhone}`
        : `+509${cleanPhone}`;

    const numAmount = Number(topupAmount) || 0;
    if (numAmount <= 0) {
      toast.error("Ingresa un monto válido para la recarga.");
      return;
    }

    if (effectiveTopupRateToHtg <= 0 || estimatedTopupHtg <= 0) {
      toast.error(`Falta configurar la tasa de recarga (${agentCurrency} → HTG).`);
      return;
    }

    if (estimatedTopupHtg < topupMinHtg || estimatedTopupHtg > topupMaxHtg) {
      toast.error(
        `El proveedor permite recargas entre ${topupMinHtg} y ${topupMaxHtg} HTG (mínimo aprox. ${suggestedMinPayAmount ?? ""} ${agentCurrency}).`,
      );
      return;
    }

    if (!isAdmin && (topupsBalance < numAmount || topupsBalance <= 0)) {
      toast.error(
        `Saldo insuficiente en tu Billetera de Recargas. Tu saldo actual es de ${topupsBalance.toLocaleString()} ${agentCurrency} y esta recarga requiere ${numAmount.toLocaleString()} ${agentCurrency}. Sin saldo no puedes realizar envíos.`,
      );
      return;
    }

    setIsSubmittingTopup(true);
    try {
      const sku =
        activeTopupProduct?.skuCode ||
        (topupOperator === "Natcom" ? "HT_NM_TopUp" : "HT_DC_TopUp");
      const res = await createTopupCheckout({
        data: {
          skuCode: sku,
          operator: activeTopupProduct?.operator || topupOperator,
          countryCode: "HT",
          phone: formattedPhone,
          payAmount: numAmount,
          payCurrency: agentCurrency,
          topupAmount: estimatedTopupHtg,
          topupCurrency: "HTG",
          paymentMethod: "agent_wallet",
          originCountry: countryInfo.code || "HT",
        },
      });

      if ((res as any).mode === "direct" || (res as any).reference) {
        toast.success(`¡Recarga enviada con éxito! Ref: ${(res as any).reference}`);
        setOpenTopupModal(false);
        setTopupPhone("");
        setTopupAmount("100");
        qc.invalidateQueries({ queryKey: ["agent-topups"] });
        qc.invalidateQueries({ queryKey: ["wallets"] });
        qc.invalidateQueries({ queryKey: ["agent-wallet-txs"] });
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Error al procesar la recarga");
    } finally {
      setIsSubmittingTopup(false);
    }
  };

  const rows = useMemo(() => transfers ?? [], [transfers]);
  const currentPerformerName = useMemo(
    () => formatPerformer(profile, user?.email),
    [profile, user?.email],
  );

  const relatedProfileIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of rows as any[]) {
      if (r.user_id) ids.add(r.user_id);
      if (r.agent_id) ids.add(r.agent_id);
    }
    return Array.from(ids);
  }, [rows]);

  const { data: relatedProfiles } = useQuery({
    queryKey: ["agent-related-profiles", relatedProfileIds.join(",")],
    enabled: relatedProfileIds.length > 0,
    queryFn: async () => {
      const { data } = await supabase
        .from("profiles")
        .select("id, full_name, phone")
        .in("id", relatedProfileIds);
      return data ?? [];
    },
  });

  const profilesMap = useMemo(
    () => new Map((relatedProfiles ?? []).map((p) => [p.id, p])),
    [relatedProfiles],
  );

  // Filtrado de búsqueda para recargas
  const filteredTopups = useMemo(() => {
    const list = agentTopups ?? [];
    if (!searchQuery.trim()) return list;
    const q = searchQuery.toLowerCase().trim();
    return list.filter((tp: any) =>
      [tp.reference, tp.phone, tp.operator, tp.sku_code, tp.country_code, tp.origin_country]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q)),
    );
  }, [agentTopups, searchQuery]);

  // Filtrado de búsqueda
  const filteredRows = useMemo(() => {
    if (!searchQuery.trim()) return rows;
    const q = searchQuery.toLowerCase().trim();
    return rows.filter(
      (t) =>
        t.reference.toLowerCase().includes(q) ||
        t.recipient_name.toLowerCase().includes(q) ||
        t.recipient_phone.toLowerCase().includes(q) ||
        t.recipient_city.toLowerCase().includes(q),
    );
  }, [rows, searchQuery]);

  // Mis operaciones como agente independiente
  const myOperations = filteredRows.filter(
    (t) => t.agent_id === user?.id || (isAdmin && t.agent_id),
  );

  // Solicitudes en efectivo pendientes por cobrar en ventanilla
  const pendingCashPickups = filteredRows.filter(
    (t) => t.status === "awaiting_payment" && t.payment_method === "cash_agent",
  );

  // Operaciones activas en proceso
  const activeOperations = myOperations.filter(
    (t) => t.status === "processing" || t.status === "paid" || t.status === "ready_for_pickup",
  );

  // Historial completado
  const completedOperations = myOperations.filter((t) => t.status === "completed");

  // Suma total de efectivo recaudado por este agente
  const totalCashCollected = myOperations
    .filter((t) => t.payment_method === "cash_agent" && t.status !== "cancelled")
    .reduce(
      (acc, t) => {
        const cur = t.send_currency;
        acc[cur] = (acc[cur] ?? 0) + Number(t.total_send ?? 0);
        return acc;
      },
      {} as Record<string, number>,
    );

  const totalCashLabel =
    Object.keys(totalCashCollected).length === 0
      ? "0.00"
      : Object.entries(totalCashCollected)
          .map(([cur, val]) => money(val, cur))
          .join(" · ");

  // Comisiones acumuladas ganadas por este agente
  const commissions = myOperations
    .filter((t) => t.status !== "cancelled")
    .reduce(
      (acc, t) => {
        const cur = t.send_currency;
        acc[cur] = (acc[cur] ?? 0) + Number(t.agent_commission_send ?? 0);
        return acc;
      },
      {} as Record<string, number>,
    );

  const commissionsLabel =
    Object.keys(commissions).length === 0
      ? "0.00"
      : Object.entries(commissions)
          .map(([cur, val]) => money(val, cur))
          .join(" · ");

  if (loading) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="size-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Cabecera Principal */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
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
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{t("agent.title")}</h1>
              {isSuperAgent ? (
                <Badge className="border-2 border-indigo-300 bg-indigo-50 text-indigo-900 font-bold gap-1 shadow-2xs">
                  <Sparkles className="size-3 text-indigo-600" /> {t("roles.super_agent")}
                </Badge>
              ) : (
                <Badge
                  variant="outline"
                  className="border-2 border-emerald-300 bg-emerald-50 text-emerald-800 font-bold"
                >
                  {t("agent.cash_only")}
                </Badge>
              )}
            </div>
            <p className="text-xs sm:text-sm text-muted-foreground mt-0.5">
              {t("agent.subtitle")}
            </p>
          </div>
        </div>

        {/* Botones de Acción Rápida (Todo integrado dentro del panel, lado a lado) */}
        <div className="flex flex-row items-center gap-2 overflow-x-auto pb-1 sm:pb-0 sm:overflow-visible">
          {isSuperAgent && (
            <Button
              onClick={() => setOpenAddAgentModal(true)}
              className="gap-2 bg-indigo-700 hover:bg-indigo-800 text-white font-extrabold shadow-sm text-xs sm:text-sm whitespace-nowrap shrink-0 rounded-xl"
            >
              <UserPlus className="size-4" />
              <span>{t("agent.add_agent")}</span>
            </Button>
          )}

          <Button
            onClick={() => {
              if (!isAdmin && transfersBalance <= 0) {
                toast.error(
                  "No tienes saldo operativo disponible. Como agente, no puedes realizar transferencias sin saldo suficiente. Contacta a un administrador para recargar tu cuenta.",
                );
                return;
              }
              setOpenNewCashModal(true);
            }}
            className="gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold shadow-sm text-xs sm:text-sm whitespace-nowrap shrink-0 rounded-xl"
          >
            <PlusCircle className="size-4" />
            <span>{t("agent.new_cash_op")}</span>
          </Button>

          <Button
            onClick={() => {
              if (!isAdmin && topupsBalance <= 0) {
                toast.error(
                  "No tienes saldo operativo disponible para recargas. Como agente, no puedes realizar recargas sin saldo suficiente. Contacta a un administrador para recargar tu cuenta.",
                );
                return;
              }
              setOpenTopupModal(true);
            }}
            className="gap-2 bg-sky-700 hover:bg-sky-800 text-white font-extrabold shadow-sm text-xs sm:text-sm whitespace-nowrap shrink-0 rounded-xl"
          >
            <Smartphone className="size-4" />
            <span>{t("agent.new_topup")}</span>
          </Button>
        </div>
      </div>

      {/* Resumen de Red para Super Agente */}
      {isSuperAgent && (
        <div className="grid gap-3 grid-cols-1 sm:grid-cols-3 rounded-2xl bg-gradient-to-r from-indigo-50/90 via-purple-50/80 to-blue-50/90 p-4 border-2 border-indigo-200/80 shadow-2xs">
          <div className="flex items-center gap-3">
            <div className="size-11 rounded-xl bg-indigo-600 text-white grid place-items-center shadow-xs shrink-0">
              <Users className="size-5" />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-900">
                {t("agent.my_network")}
              </p>
              <p className="text-xl font-black text-indigo-950">
                {subAgentsData?.summary.totalAgents ?? 0}{" "}
                {subAgentsData?.summary.totalAgents === 1 ? "agente" : "agentes"}
              </p>
              <p className="text-[11px] text-indigo-700">{t("agent.network_desc")}</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="size-11 rounded-xl bg-purple-600 text-white grid place-items-center shadow-xs shrink-0">
              <Coins className="size-5" />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-purple-900">
                {t("agent.network_commissions")}
              </p>
              <p className="text-xl font-black text-purple-950">
                +{(subAgentsData?.summary.totalCommissionsHTG ?? 0).toLocaleString()} HTG
              </p>
              <p className="text-[11px] text-purple-700">Por envíos de tus agentes</p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <div className="size-11 rounded-xl bg-blue-600 text-white grid place-items-center shadow-xs shrink-0">
              <TrendingUp className="size-5" />
            </div>
            <div>
              <p className="text-[11px] font-bold uppercase tracking-wider text-blue-900">
                {t("agent.network_volume")}
              </p>
              <p className="text-xl font-black text-blue-950">
                {(subAgentsData?.summary.totalVolumeHTG ?? 0).toLocaleString()} HTG
              </p>
              <p className="text-[11px] text-blue-700">
                {subAgentsData?.summary.totalOperations ?? 0} operaciones liquidadas
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tarjetas KPI de Rendimiento del Agente (Dos billeteras independientes) */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <StatCard
          icon={Banknote}
          label={`${t("agent.wallet_transfers")} (${activeTransfersCurrency})`}
          value={transfersBalanceLabel}
          tone="text-emerald-800 font-black"
          hint={
            isAdmin
              ? "Los administradores no requieren saldo"
              : `${countryInfo.flag} Saldo asignado en ${countryInfo.name} (${activeTransfersCurrency})`
          }
        />
        {otherWallets.map((ow) => (
          <StatCard
            key={ow.id || ow.currency}
            icon={Banknote}
            label={`${t("agent.wallet_transfers")} (${ow.currency})`}
            value={`${Number(ow.balance).toLocaleString()} ${ow.currency}`}
            tone="text-emerald-800 font-black"
            hint={`Saldo en billetera secundaria (${ow.currency})`}
          />
        ))}
        <StatCard
          icon={Smartphone}
          label={`${t("agent.wallet_topups")} (${agentCurrency})`}
          value={topupsBalanceLabel}
          tone="text-cyan-800 font-black"
          hint={
            isAdmin
              ? "Los administradores no requieren saldo"
              : `${countryInfo.flag} Saldo asignado para recargas (${agentCurrency})`
          }
        />
        <StatCard
          icon={Banknote}
          label={t("agent.cash_in_hand")}
          value={totalCashLabel}
          tone="text-slate-900 font-black"
          hint="Total recaudado en mano"
        />
        <StatCard
          icon={Coins}
          label={t("agent.commissions_earned")}
          value={commissionsLabel}
          tone="text-emerald-700 font-black"
          hint="Ganancia neta acumulada"
        />
        <StatCard
          icon={Clock}
          label={t("agent.in_process")}
          value={String(activeOperations.length)}
          tone="text-amber-700 font-black"
          hint="En entrega o dispersión"
        />
        <StatCard
          icon={CheckCircle2}
          label={t("agent.completed")}
          value={String(completedOperations.length)}
          tone="text-emerald-700 font-black"
          hint="Entregadas exitosamente"
        />
      </div>

      {/* Buscador de Envíos */}
      <div className="relative">
        <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
        <Input
          placeholder={t("agent.search_placeholder")}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="pl-10 h-11 bg-card/60"
        />
      </div>

      {/* Pestañas Centralizadas de Todas las Transacciones del Agente */}
      <Tabs defaultValue="my_operations" className="space-y-4">
        <TabsList
          className={`grid w-full ${
            isSuperAgent ? "grid-cols-2 sm:grid-cols-6" : "grid-cols-2 sm:grid-cols-5"
          }`}
        >
          <TabsTrigger value="my_operations">
            {t("agent.tab_transfers")} ({myOperations.length})
          </TabsTrigger>
          <TabsTrigger value="topups">
            {t("agent.tab_topups_short")} ({agentTopups?.length ?? 0})
          </TabsTrigger>
          <TabsTrigger value="pending_cash">
            {t("agent.tab_pending_cash")} ({pendingCashPickups.length})
          </TabsTrigger>
          <TabsTrigger value="history">
            {t("agent.tab_commissions")} ({completedOperations.length})
          </TabsTrigger>
          <TabsTrigger value="wallets">
            {t("agent.tab_wallets")} ({agentWalletTxs?.length ?? 0})
          </TabsTrigger>
          {isSuperAgent && (
            <TabsTrigger
              value="network"
              className="data-[state=active]:bg-indigo-600 data-[state=active]:text-white font-bold"
            >
              {t("agent.tab_network")} ({subAgentsData?.agents.length ?? 0})
            </TabsTrigger>
          )}
        </TabsList>

        {/* Tab 1: Mis Operaciones de Envío de Dinero */}
        <TabsContent value="my_operations" className="space-y-3">
          <Section
            title="Operaciones de Remesas de tu Agencia"
            description="Envíos registrados o cobrados en efectivo por tu punto de atención."
            rows={myOperations}
            advance={advance}
            changeStage={changeStage}
            cancel={cancel}
            isAdmin={isAdmin}
            currentUserId={user?.id}
            currentPerformerName={currentPerformerName}
            profilesMap={profilesMap}
          />
        </TabsContent>

        {/* Tab 2: Recargas Telefónicas DingConnect de la Agencia */}
        <TabsContent value="topups" className="space-y-3">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Smartphone className="size-4 text-cyan-700" />
                  <span>Recargas Telefónicas de tu Agencia</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  Recargas enviadas a Digicel y Natcom Haití directamente desde tu Billetera de Recargas.
                </CardDescription>
              </div>
              <Button
                size="sm"
                onClick={() => setOpenTopupModal(true)}
                className="gap-1.5 bg-cyan-600 hover:bg-cyan-700 text-white font-bold text-xs shadow-xs rounded-xl"
              >
                <PlusCircle className="size-3.5" />
                <span>Nueva Recarga</span>
              </Button>
            </CardHeader>
            <CardContent>
              {isLoadingTopups ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  Cargando historial de recargas...
                </div>
              ) : !agentTopups || agentTopups.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground space-y-2">
                  <p>Aún no has registrado ninguna recarga telefónica desde tu panel.</p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setOpenTopupModal(true)}
                    className="gap-1.5 text-xs text-cyan-800 border-2 border-cyan-400 bg-cyan-50 hover:bg-cyan-100 font-bold rounded-xl"
                  >
                    <Smartphone className="size-3.5" />
                    <span>Realizar Primera Recarga</span>
                  </Button>
                </div>
              ) : filteredTopups.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  No se encontraron recargas que coincidan con tu búsqueda.
                </div>
              ) : (
                <div className="space-y-3">
                  {filteredTopups.map((topup: any) => {
                    const isDigicel = String(topup.operator).toLowerCase().includes("digicel");
                    const payAmt = Number(topup.pay_amount ?? topup.amount ?? 0);
                    const payCur = topup.pay_currency || topup.currency || agentCurrency;
                    const recvAmt = Number(topup.amount ?? 0);
                    const recvCur = topup.currency || agentCurrency;
                    const meta = (topup.provider_response || {}) as Record<string, any>;
                    const originLabel =
                      topup.origin_country || meta["origin_country"] || countryInfo.code || payCur;
                    const methodRaw =
                      topup.payment_method || meta["payment_method"] || "agent_wallet";
                    const destLabel = topup.country_code || recvCur;

                    return (
                      <div
                        key={topup.id}
                        className="flex flex-col gap-3 rounded-2xl border-2 border-slate-200/90 bg-white p-4 transition-all hover:bg-slate-50/80 shadow-2xs sm:flex-row sm:items-center sm:justify-between"
                      >
                        {/* Información del Operador, Teléfono y Ruta */}
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <div
                              className={`size-8 rounded-xl grid place-items-center shrink-0 ${
                                isDigicel
                                  ? "bg-rose-50 text-rose-700 border-2 border-rose-200"
                                  : "bg-cyan-50 text-cyan-800 border-2 border-cyan-200"
                              }`}
                            >
                              <Smartphone className="size-4" />
                            </div>
                            <p className="font-extrabold text-slate-900 text-sm sm:text-base font-mono">
                              {topup.phone}
                            </p>
                            <Badge
                              variant="outline"
                              className={
                                isDigicel
                                  ? "bg-rose-50 text-rose-700 border-rose-300 text-[10px] font-extrabold py-0.5"
                                  : "bg-cyan-50 text-cyan-800 border-cyan-300 text-[10px] font-extrabold py-0.5"
                              }
                            >
                              {topup.operator || topup.sku_code || "Telefonía"}
                            </Badge>
                            <Badge
                              variant="outline"
                              className="border-emerald-300 text-emerald-800 bg-emerald-50 text-[10px] font-extrabold py-0.5"
                            >
                              📱 {paymentLabel(methodRaw)}
                            </Badge>
                          </div>

                          <p className="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-slate-800">
                              {topup.reference}
                            </span>
                            <span>·</span>
                            <span className="font-semibold text-slate-700">
                              {originLabel} → {destLabel}
                            </span>
                            <span>·</span>
                            <span>{shortDate(topup.created_at)}</span>
                          </p>
                        </div>

                        {/* Montos, Estado y Recibo (igual a Envíos de Dinero) */}
                        <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                          <div className="text-left sm:text-right">
                            <p className="font-black text-slate-900 text-sm sm:text-base font-mono">
                              {money(payAmt, payCur)}
                            </p>
                            <p className="text-xs font-bold text-emerald-700">
                              Recibe: {money(recvAmt, recvCur)}
                            </p>
                          </div>

                          <Badge
                            className={
                              TOPUP_STATUS_TONE[topup.status] ?? TOPUP_STATUS_TONE["pending"]
                            }
                            variant="secondary"
                          >
                            {TOPUP_STATUS_LABEL[topup.status] ?? topup.status}
                          </Badge>

                          <Button
                            size="sm"
                            className="gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold shadow-xs hover:scale-105 active:scale-95 transition-all border border-emerald-500 text-xs px-3.5"
                            onClick={() => openTopupReceipt(topup, currentPerformerName)}
                          >
                            <FileText className="size-3.5" />
                            Generar recibo
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 3: Pendientes por Cobrar en Ventanilla */}
        <TabsContent value="pending_cash" className="space-y-3">
          <Section
            title="Solicitudes Pendientes de Cobro en Efectivo"
            description="Clientes que crearon un envío para pagar en efectivo en una agencia autorizada."
            rows={pendingCashPickups}
            advance={advance}
            changeStage={changeStage}
            cancel={cancel}
            isAdmin={isAdmin}
            currentUserId={user?.id}
            currentPerformerName={currentPerformerName}
            profilesMap={profilesMap}
            isClaimView
          />
        </TabsContent>

        {/* Tab 4: Historial y Comisiones */}
        <TabsContent value="history" className="space-y-3">
          <Section
            title="Historial de Operaciones Entregadas"
            description="Transacciones completadas con el desglose de comisión recibida."
            rows={completedOperations}
            advance={advance}
            changeStage={changeStage}
            cancel={cancel}
            isAdmin={isAdmin}
            currentUserId={user?.id}
            currentPerformerName={currentPerformerName}
            profilesMap={profilesMap}
            readOnly
          />
        </TabsContent>

        {/* Tab 5: Movimientos de Billetera y Saldo */}
        <TabsContent value="wallets" className="space-y-3">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between pb-3">
              <div>
                <CardTitle className="text-base flex items-center gap-2">
                  <Coins className="size-4 text-emerald-700" />
                  <span>Historial de Movimientos de Saldo</span>
                </CardTitle>
                <CardDescription className="text-xs">
                  Registro de asignaciones de administrador, débitos por envíos, recargas y reembolsos.
                </CardDescription>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => refetchWalletTxs()}
                className="gap-1.5 text-xs text-muted-foreground hover:text-foreground"
              >
                <RefreshCw className="size-3.5" />
                <span>Actualizar</span>
              </Button>
            </CardHeader>
            <CardContent>
              {isLoadingWalletTxs ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  Cargando movimientos de billetera...
                </div>
              ) : !agentWalletTxs || agentWalletTxs.length === 0 ? (
                <div className="py-12 text-center text-xs text-muted-foreground">
                  Aún no se registran movimientos en tus billeteras.
                </div>
              ) : (
                <div className="space-y-2">
                  {agentWalletTxs.map((tx: any) => {
                    const isPositive = Number(tx.amount) > 0;
                    const isTopup =
                      String(tx.currency || "").endsWith("_RECARGAS") ||
                      String(tx.kind).includes("topup");
                    return (
                      <div
                        key={tx.id}
                        className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-2xl border-2 border-slate-200/90 bg-white hover:bg-slate-50 transition-colors shadow-2xs"
                      >
                        <div className="flex items-center gap-3">
                          <div
                            className={`size-9 rounded-xl grid place-items-center shrink-0 ${
                              isPositive
                                ? "bg-emerald-50 text-emerald-700 border-2 border-emerald-200"
                                : "bg-slate-100 text-slate-700 border-2 border-slate-200"
                            }`}
                          >
                            {isPositive ? (
                              <ArrowUpRight className="size-4" />
                            ) : (
                              <ArrowDownLeft className="size-4" />
                            )}
                          </div>
                          <div>
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-extrabold text-xs text-slate-900">
                                {tx.description ||
                                  (isPositive ? "Asignación de saldo" : "Débito operativo")}
                              </span>
                              <Badge
                                variant="outline"
                                className={`text-[10px] font-extrabold ${
                                  isTopup
                                    ? "bg-cyan-50 text-cyan-800 border-cyan-300"
                                    : "bg-emerald-50 text-emerald-800 border-emerald-300"
                                }`}
                              >
                                {isTopup ? "📱 Recargas" : "💸 Envíos"}
                              </Badge>
                            </div>
                            <p className="text-[11px] text-slate-500 font-medium mt-0.5">
                              {new Date(tx.created_at).toLocaleDateString("es-ES", {
                                day: "2-digit",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </p>
                          </div>
                        </div>

                        <div className="text-right">
                          <p
                            className={`font-mono font-black text-sm ${
                              isPositive ? "text-emerald-700" : "text-slate-800"
                            }`}
                          >
                            {isPositive
                              ? `+${Number(tx.amount).toLocaleString()}`
                              : Number(tx.amount).toLocaleString()}{" "}
                            <span className="text-xs font-bold text-slate-500">
                              {String(tx.currency || agentCurrency).replace("_RECARGAS", "")}
                            </span>
                          </p>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        {/* Tab 6: Mi Red de Agentes (Exclusivo para Super Agente) */}
        {isSuperAgent && (
          <TabsContent value="network" className="space-y-4">
            {/* Sección 1: Lista de Agentes Subordinados */}
            <Card className="border-2 border-indigo-200/90 shadow-2xs">
              <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pb-3">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    <Users className="size-4 text-indigo-700" />
                    Agentes Registrados bajo tu Red ({subAgentsData?.agents.length ?? 0})
                  </CardTitle>
                  <CardDescription className="text-xs">
                    Agentes que operan bajo tu supervisión. Ganas un porcentaje automático por cada transacción que realicen.
                  </CardDescription>
                </div>
                <Button
                  onClick={() => setOpenAddAgentModal(true)}
                  size="sm"
                  className="gap-1.5 bg-indigo-700 hover:bg-indigo-800 text-white font-bold text-xs rounded-xl shadow-xs shrink-0"
                >
                  <UserPlus className="size-3.5" />
                  Adicionar Agente
                </Button>
              </CardHeader>
              <CardContent>
                {(!subAgentsData?.agents || subAgentsData.agents.length === 0) ? (
                  <div className="py-10 text-center space-y-3 border border-dashed rounded-2xl border-indigo-200 bg-indigo-50/30">
                    <div className="size-12 rounded-full bg-indigo-100 text-indigo-700 mx-auto grid place-items-center">
                      <Users className="size-6" />
                    </div>
                    <div>
                      <p className="text-sm font-bold text-indigo-950">Aún no tienes agentes en tu red</p>
                      <p className="text-xs text-muted-foreground mt-0.5 max-w-md mx-auto">
                        Haz clic en &quot;Adicionar Agente&quot; para seleccionar o registrar clientes y comenzar a ganar comisiones automáticas por cada envío que procesen.
                      </p>
                    </div>
                    <Button
                      onClick={() => setOpenAddAgentModal(true)}
                      size="sm"
                      className="gap-2 bg-indigo-700 hover:bg-indigo-800 text-white font-bold text-xs rounded-xl"
                    >
                      <UserPlus className="size-4" />
                      Adicionar mi primer agente
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {subAgentsData.agents.map((ag) => (
                      <div
                        key={ag.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl border-2 border-indigo-100 bg-white hover:bg-indigo-50/40 transition-colors shadow-2xs"
                      >
                        <div className="flex items-start gap-3">
                          <div className="size-10 rounded-xl bg-indigo-100 text-indigo-800 font-black grid place-items-center shrink-0 text-sm">
                            {(ag.fullName || "A").slice(0, 2).toUpperCase()}
                          </div>
                          <div>
                            <div className="flex items-center gap-2">
                              <p className="font-bold text-sm text-foreground">
                                {ag.fullName}
                              </p>
                              <Badge className="bg-indigo-50 text-indigo-800 border border-indigo-300 font-bold text-[10px]">
                                {ag.commissionPercent}% Comisión
                              </Badge>
                            </div>
                            <p className="text-xs text-muted-foreground font-mono mt-0.5">
                              {ag.phone || "Sin teléfono"}
                            </p>
                            <div className="flex flex-wrap items-center gap-2 mt-1.5 text-xs">
                              {(() => {
                                const agCur = ag.currency || getCurrencyFromPhone(ag.phone, ag.country);
                                return (
                                  <>
                                    <span className="font-semibold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded-md border border-emerald-200">
                                      Saldo Envíos: {ag.balanceHTG.toLocaleString()} {agCur}
                                    </span>
                                    <span className="font-semibold text-cyan-800 bg-cyan-50 px-2 py-0.5 rounded-md border border-cyan-200">
                                      Saldo Recargas: {ag.balanceTopupsHTG.toLocaleString()} {agCur}
                                    </span>
                                  </>
                                );
                              })()}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center justify-between sm:justify-end gap-3 pt-2 sm:pt-0 border-t sm:border-t-0 border-border/60">
                          <div className="text-left sm:text-right">
                            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                              Generado para ti
                            </p>
                            <p className="font-black text-sm text-indigo-900">
                              +{ag.commissionsGenerated.toLocaleString()} HTG
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              {ag.totalTransfersCount} envíos ({ag.totalVolumeSend.toLocaleString()} HTG)
                            </p>
                          </div>
                          {isAdmin && (
                            <Button
                              size="sm"
                              onClick={() => {
                                setSelectedAgentForTransfer(ag);
                                setOpenTransferModal(true);
                              }}
                              className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs gap-1.5 rounded-xl h-9 px-3 shrink-0 shadow-2xs"
                              title="Adicionar saldo operativo (Admin)"
                            >
                              <Wallet className="size-3.5" />
                              <span>Adicionar Saldo</span>
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleRemoveAgent(ag.id, ag.fullName)}
                            className="text-red-600 hover:text-red-700 hover:bg-red-50 size-9 p-0 rounded-xl shrink-0"
                            title="Desvincular de mi red"
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Sección 2: Historial de Operaciones de los Agentes */}
            <Card className="border-2 border-slate-200/90 shadow-2xs">
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <Coins className="size-4 text-purple-700" />
                  Operaciones de tu Red y Comisiones Ganadas
                </CardTitle>
                <CardDescription className="text-xs">
                  Detalle en tiempo real de cada envío procesado por tus agentes con la comisión acreditada a tu cuenta.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {(!subTxsData?.transactions || subTxsData.transactions.length === 0) ? (
                  <div className="py-8 text-center text-xs text-muted-foreground border border-dashed rounded-xl">
                    Tus agentes aún no han realizado transacciones registradas.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {subTxsData.transactions.map((tx) => (
                      <div
                        key={tx.id}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-2xl border-2 border-slate-200/90 bg-white hover:bg-slate-50 transition-colors shadow-2xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs font-black text-slate-800">
                              {tx.reference}
                            </span>
                            <Badge variant="outline" className="text-[10px] uppercase font-bold">
                              {tx.deliveryMethod}
                            </Badge>
                            <Badge className="bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                              {STATUS_LABEL[tx.status as TransferStatus] || tx.status}
                            </Badge>
                          </div>
                          <p className="text-xs text-slate-800 mt-1">
                            Agente: <strong className="text-indigo-950">{tx.agentName}</strong>
                            {tx.agentPhone && <span className="text-muted-foreground font-mono"> ({tx.agentPhone})</span>}
                            {" → "}
                            Beneficiario: <strong>{tx.recipientName}</strong>
                          </p>
                          <p className="text-[11px] text-muted-foreground mt-0.5">
                            {new Date(tx.createdAt).toLocaleString()} · Envío: {tx.amountSend} {tx.sendCurrency} → Recibe: {tx.amountReceive} {tx.receiveCurrency}
                          </p>
                        </div>

                        <div className="text-left sm:text-right pt-2 sm:pt-0 border-t sm:border-t-0 border-border/60">
                          <p className="text-[10px] font-bold uppercase tracking-wider text-purple-900">
                            Tu Comisión de Red
                          </p>
                          <p className="font-black text-sm text-purple-700">
                            +{tx.superAgentCommission} {tx.sendCurrency}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>
        )}
      </Tabs>

      {/* Modal: Nueva Transacción en Efectivo en Ventanilla */}
      <Dialog open={openNewCashModal} onOpenChange={setOpenNewCashModal}>
        <DialogContent className="w-[calc(100vw-1.5rem)] max-w-lg max-h-[90vh] overflow-y-auto overflow-x-hidden p-4 sm:p-6 bg-white border border-slate-200 shadow-2xl rounded-3xl text-slate-900">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-lg sm:text-xl font-black text-slate-900">
              <div className="size-8 rounded-xl bg-emerald-600 text-white grid place-items-center shadow-xs shrink-0">
                <Banknote className="size-5" />
              </div>
              <span className="truncate">Nueva Transacción en Efectivo</span>
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600 font-medium">
              Ventanilla de agente: Recibe el efectivo en mano y registra el envío hacia Haití.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateCashTransfer} className="space-y-4 pt-2 min-w-0">
            {/* Aviso Solo Efectivo */}
            <div className="rounded-2xl bg-emerald-100/90 border-2 border-emerald-400 p-3.5 text-xs text-emerald-950 flex items-center gap-2.5 shadow-2xs">
              <ShieldCheck className="size-5 shrink-0 text-emerald-800" />
              <span className="leading-relaxed">
                <strong className="font-black text-emerald-950">Solo Efectivo:</strong> Debes cobrar el importe físico directamente al
                cliente en tu ventanilla antes de confirmar.
              </span>
            </div>

            {/* País de Origen del Agente */}
            <div className="space-y-1.5">
              <Label className="text-xs font-black text-slate-900">País de Origen (Moneda de cobro)</Label>
              <Select value={originCountry} onValueChange={setOriginCountry}>
                <SelectTrigger className="bg-white border-2 border-slate-300 text-slate-900 font-bold rounded-xl focus:border-emerald-600">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {origins.map((c) => (
                    <SelectItem key={c.code} value={c.code}>
                      {c.flag} {c.name} ({c.currency})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Datos del Destinatario en Haití */}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="recipientName" className="text-xs font-black text-slate-900">
                  Nombre Completo del Destinatario
                </Label>
                <Input
                  id="recipientName"
                  placeholder="Ej. Jean-Baptiste Pierre"
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  required
                  className="bg-white border-2 border-slate-300 text-slate-900 focus:border-emerald-600 rounded-xl font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="recipientPhone" className="text-xs font-black text-slate-900">
                  Teléfono (Haití +509)
                </Label>
                <Input
                  id="recipientPhone"
                  placeholder="509XXXXXXXX"
                  value={recipientPhone}
                  onChange={(e) => setRecipientPhone(e.target.value)}
                  required
                  className="bg-white border-2 border-slate-300 text-slate-900 focus:border-emerald-600 rounded-xl font-mono font-bold"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-black text-slate-900">Ciudad de Entrega</Label>
                <Select value={recipientCity} onValueChange={setRecipientCity}>
                  <SelectTrigger className="bg-white border-2 border-slate-300 text-slate-900 font-bold rounded-xl focus:border-emerald-600">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {citiesFor("HT").map((city) => (
                      <SelectItem key={city} value={city}>
                        {city}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* Método de Entrega en Haití */}
            <div className="space-y-1.5">
              <Label className="text-xs font-black text-slate-900">Método de Entrega en Haití</Label>
              <Select value={deliveryMethod} onValueChange={setDeliveryMethod}>
                <SelectTrigger className="bg-white border-2 border-slate-300 text-slate-900 font-bold rounded-xl focus:border-emerald-600">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {deliveryMethods("HT").map((d) => (
                    <SelectItem key={d.value} value={d.value}>
                      {d.label} — {d.hint}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {deliveryMethod === "natcash" ? (
                <p className="text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2">
                  ⚡ Natcom (NatCash): Min 3,998 HTG · Max 75,000 HTG per transaction · whole numbers only
                </p>
              ) : (
                <p className="text-[11px] font-medium text-slate-600">
                  MonCash: máximo 75,000 HTG por transacción.
                </p>
              )}
            </div>

            {/* Monto Recibido en Efectivo */}
            <div className="space-y-1.5">
              <Label htmlFor="amountSend" className="text-xs font-black text-slate-900">
                Monto en Efectivo a Enviar ({sendCur})
              </Label>
              <Input
                id="amountSend"
                type="number"
                step="any"
                min="1"
                placeholder={`0.00 ${sendCur}`}
                value={amountSend}
                onChange={(e) => setAmountSend(e.target.value)}
                required
                className="bg-white border-2 border-slate-300 text-slate-900 focus:border-emerald-600 rounded-xl font-mono font-black text-lg"
              />
            </div>

            {/* Desglose de cotización en tiempo real */}
            {parsedAmount > 0 && (
              <div className="rounded-2xl border-2 border-slate-200 bg-slate-50/90 p-4 space-y-2.5 text-xs text-slate-800 shadow-xs">
                <div className="flex justify-between items-center text-slate-600">
                  <span className="font-semibold">Tasa de cambio:</span>
                  <span className="font-mono font-bold text-slate-900 bg-white px-2.5 py-0.5 rounded-lg border border-slate-200">
                    1 {sendCur} = {Number(effectiveCfg.rate).toFixed(4)} {recvCur}
                  </span>
                </div>
                <div className="flex justify-between items-center text-slate-600">
                  <span className="font-semibold">Tarifa de envío:</span>
                  <span className="font-bold text-slate-900">{money(q.fee, sendCur)}</span>
                </div>
                <div className="flex justify-between items-center font-black border-t border-slate-200 pt-2 text-sm text-slate-900">
                  <span>Total en Efectivo a Cobrar:</span>
                  <span className="text-emerald-700 font-mono text-base font-black">{money(q.total, sendCur)}</span>
                </div>
                <div className="flex justify-between items-center font-black text-sm text-slate-900 bg-emerald-100/70 border border-emerald-300 p-2.5 rounded-xl">
                  <span className="text-emerald-950">Destinatario Recibe en Haití:</span>
                  <span className="text-emerald-800 font-mono text-base font-black">{money(q.receives, recvCur)}</span>
                </div>
                <div className="flex justify-between items-center border-t border-slate-200 pt-2 text-emerald-900 font-bold">
                  <span>Tu Comisión como Agente:</span>
                  <span className="text-emerald-800 font-mono text-sm bg-emerald-100 px-2.5 py-0.5 rounded-md border border-emerald-300">
                    +{money(q.commission, sendCur)}
                  </span>
                </div>
                <div className="pt-1 text-[11px] text-slate-600 flex items-center gap-1.5 font-medium">
                  <CheckCircle2 className="size-3.5 text-emerald-600" />
                  <span>
                    Método de pago: <strong className="text-slate-900">Efectivo en Ventanilla (cash_agent)</strong>
                  </span>
                </div>
              </div>
            )}

            {/* Estado de Billetera de Envíos de Dinero */}
            <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/90 p-3.5 sm:p-4 text-xs space-y-2 shadow-xs min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-black text-emerald-950 flex items-center gap-2 text-sm">
                  <div className="size-7 rounded-lg bg-emerald-700 text-white grid place-items-center shadow-xs shrink-0">
                    <Banknote className="size-4" />
                  </div>
                  Billetera de Envíos de Dinero
                </span>
                <span className="font-mono font-black text-emerald-950 text-sm sm:text-base bg-white border-2 border-emerald-400 px-3 py-1 rounded-xl shadow-2xs shrink-0">
                  {transfersBalance.toLocaleString()} {activeTransfersCurrency}
                </span>
              </div>
              {!isAdmin && parsedAmount > 0 && requiredTransferAmount > transfersBalance ? (
                <p className="text-rose-900 bg-rose-50 border-2 border-rose-300 p-2.5 rounded-xl font-bold break-words text-xs">
                  ⚠️ Saldo insuficiente: Tienes {transfersBalance.toLocaleString()} {activeTransfersCurrency} y esta operación requiere {requiredTransferAmount.toLocaleString()} {requiredTransferCurrency}. Sin saldo operativo no puedes realizar el envío.
                </p>
              ) : (
                <p className="text-emerald-950 font-bold leading-relaxed break-words">
                  El monto ({parsedAmount > 0 ? `${requiredTransferAmount.toLocaleString()} ${requiredTransferCurrency}` : `en ${activeTransfersCurrency}`}) se descontará de tu Billetera de Envíos de Dinero.
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="note" className="text-xs font-black text-slate-900">
                Nota interna (Opcional)
              </Label>
              <Textarea
                id="note"
                rows={2}
                placeholder="Observación o detalle del cliente..."
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={300}
                className="bg-white border-2 border-slate-300 text-slate-900 focus:border-emerald-600 rounded-xl font-medium"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setOpenNewCashModal(false)}
                disabled={isSubmittingCash}
                className="text-slate-600 hover:text-slate-900"
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={
                  isSubmittingCash ||
                  parsedAmount <= 0 ||
                  (!isAdmin &&
                    (transfersBalance <= 0 ||
                      (parsedAmount > 0 && requiredTransferAmount > transfersBalance)))
                }
                className="gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold rounded-xl py-2.5 shadow-md"
              >
                <Banknote className="size-4" />
                {isSubmittingCash
                  ? "Registrando..."
                  : !isAdmin && parsedAmount > 0 && requiredTransferAmount > transfersBalance
                    ? "Saldo insuficiente para enviar"
                    : "Cobrar en Efectivo y Procesar"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal: Cobrar con Código de Referencia */}
      <Dialog open={openClaimModal} onOpenChange={setOpenClaimModal}>
        <DialogContent className="max-w-md bg-white border border-slate-200 shadow-2xl rounded-3xl text-slate-900">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-xl font-black text-slate-900">
              <div className="size-8 rounded-xl bg-emerald-600 text-white grid place-items-center shadow-xs">
                <Search className="size-5" />
              </div>
              Cobrar Transferencia con Referencia
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600 font-medium">
              Si un cliente creó un envío en la app y seleccionó &ldquo;Efectivo con agente&rdquo;,
              ingresa su código de referencia para cobrar el efectivo en ventanilla y procesarlo.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleClaimByReference} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label htmlFor="claimReference" className="text-xs font-bold text-slate-800">
                Código de Referencia (Ej. LR-123456)
              </Label>
              <Input
                id="claimReference"
                placeholder="LR-..."
                value={claimReference}
                onChange={(e) => setClaimReference(e.target.value.toUpperCase())}
                required
                className="font-mono text-base font-bold uppercase bg-slate-50 border-slate-300 focus:bg-white text-slate-900 rounded-xl"
              />
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setOpenClaimModal(false)}
                disabled={isClaiming}
                className="text-slate-600 hover:text-slate-900"
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={isClaiming || !claimReference.trim()}
                className="gap-2 bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold rounded-xl py-2.5 shadow-md"
              >
                <CheckCircle2 className="size-4" />
                {isClaiming ? "Buscando..." : "Confirmar Cobro en Efectivo"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal: Nueva Recarga Telefónica DingConnect (Integrada en el Panel) */}
      <Dialog open={openTopupModal} onOpenChange={setOpenTopupModal}>
        <DialogContent className="max-w-md bg-white border border-slate-200 shadow-2xl rounded-3xl text-slate-900">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2.5 text-xl font-black text-slate-900">
              <div className="size-8 rounded-xl bg-cyan-600 text-white grid place-items-center shadow-xs">
                <Smartphone className="size-5" />
              </div>
              Nueva Recarga Telefónica (Haití)
            </DialogTitle>
            <DialogDescription className="text-xs text-slate-600 font-medium">
              Envía recargas de Digicel o Natcom al instante. El costo se debita directamente de tu
              Billetera de Recargas.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleCreateTopup} className="space-y-4 pt-1">
            {/* Selector de Operador */}
            <div className="space-y-1.5">
              <Label className="text-xs font-bold text-slate-800">Operador Telefónico</Label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setTopupOperator("Digicel")}
                  className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border-2 text-xs font-extrabold transition-all ${
                    topupOperator === "Digicel"
                      ? "bg-rose-50 border-rose-500 text-rose-700 shadow-xs"
                      : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  <span className="size-2.5 rounded-full bg-rose-500" />
                  Digicel Haití
                </button>
                <button
                  type="button"
                  onClick={() => setTopupOperator("Natcom")}
                  className={`flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl border-2 text-xs font-extrabold transition-all ${
                    topupOperator === "Natcom"
                      ? "bg-cyan-50 border-cyan-500 text-cyan-800 shadow-xs"
                      : "bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  <span className="size-2.5 rounded-full bg-cyan-500" />
                  Natcom Haití
                </button>
              </div>
            </div>

            {/* Número de Teléfono */}
            <div className="space-y-1.5">
              <Label htmlFor="topupPhone" className="text-xs font-bold text-slate-800">
                Número de Celular (+509)
              </Label>
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-xs font-mono font-bold text-slate-500">
                  +509
                </span>
                <Input
                  id="topupPhone"
                  type="tel"
                  placeholder="37123456"
                  value={topupPhone}
                  onChange={(e) => setTopupPhone(e.target.value.replace(/[^0-9]/g, ""))}
                  required
                  className="pl-14 font-mono text-base font-bold tracking-wider bg-slate-50 border-slate-300 focus:bg-white text-slate-900 rounded-xl"
                  maxLength={12}
                />
              </div>
            </div>

            {/* Monto de la Recarga */}
            <div className="space-y-1.5">
              <div className="flex justify-between items-center">
                <Label htmlFor="topupAmount" className="text-xs font-bold text-slate-800">
                  Monto a Recargar ({agentCurrency})
                </Label>
                <span className="text-[11px] font-semibold text-slate-500">
                  Moneda: {agentCurrency}
                </span>
              </div>
              <Input
                id="topupAmount"
                type="number"
                placeholder="250"
                value={topupAmount}
                onChange={(e) => setTopupAmount(e.target.value)}
                required
                min={1}
                max={50000}
                className="font-mono text-base font-black bg-slate-50 border-slate-300 focus:bg-white text-slate-900 rounded-xl"
              />
              <div className="flex gap-1.5 pt-1">
                {["100", "250", "500", "1000"].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setTopupAmount(preset)}
                    className={`flex-1 py-1.5 rounded-lg text-xs font-mono font-bold border transition-colors ${
                      topupAmount === preset
                        ? "bg-cyan-600 border-cyan-600 text-white shadow-xs"
                        : "bg-slate-100 border-slate-200 text-slate-700 hover:bg-slate-200"
                    }`}
                  >
                    {preset} {agentCurrency}
                  </button>
                ))}
              </div>
              {parsedTopupPayAmount > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 font-semibold">Destinatario recibe:</span>
                    <span className="font-mono font-black text-emerald-700">
                      {estimatedTopupHtg > 0
                        ? `${estimatedTopupHtg.toLocaleString()} HTG`
                        : "Sin tasa configurada"}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Rango permitido: {topupMinHtg.toLocaleString()} – {topupMaxHtg.toLocaleString()} HTG
                    {suggestedMinPayAmount != null
                      ? ` (mín. aprox. ${suggestedMinPayAmount} ${agentCurrency})`
                      : ""}
                  </p>
                  {topupOutOfRange && (
                    <p className="text-[11px] font-bold text-rose-700">
                      ⚠️ El monto convertido ({estimatedTopupHtg.toLocaleString()} HTG) está fuera del rango del operador.
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Estado de Billetera de Recargas */}
            <div className="rounded-2xl border-2 border-cyan-200 bg-cyan-50/90 p-4 text-xs space-y-2 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-cyan-950 flex items-center gap-2 text-sm">
                  <div className="size-7 rounded-lg bg-cyan-600 text-white grid place-items-center shadow-xs">
                    <Smartphone className="size-4" />
                  </div>
                  Billetera de Recargas
                </span>
                <span className="font-mono font-black text-cyan-900 text-base bg-cyan-100 border border-cyan-300 px-3 py-1 rounded-xl shadow-2xs">
                  {topupsBalance.toLocaleString()} {agentCurrency}
                </span>
              </div>
              {!isAdmin && Number(topupAmount) > 0 && Number(topupAmount) > topupsBalance ? (
                <p className="text-rose-700 bg-rose-50 border border-rose-300 p-2.5 rounded-xl font-bold flex items-center gap-2 text-xs">
                  ⚠️ Saldo insuficiente: Tienes {topupsBalance.toLocaleString()} {agentCurrency} y esta recarga requiere {Number(topupAmount).toLocaleString()} {agentCurrency}. Sin saldo en tu billetera de recargas no puedes realizar envíos.
                </p>
              ) : (
                <p className="text-cyan-950/80 font-medium leading-relaxed">
                  El monto ({Number(topupAmount) > 0 ? `${Number(topupAmount).toLocaleString()} ${agentCurrency}` : `en ${agentCurrency}`}) se descontará automáticamente de tu Billetera de Recargas.
                </p>
              )}
            </div>

            <DialogFooter className="pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setOpenTopupModal(false)}
                disabled={isSubmittingTopup}
                className="text-slate-600 hover:text-slate-900"
              >
                Cancelar
              </Button>
              <Button
                type="submit"
                disabled={
                  isSubmittingTopup ||
                  !topupPhone.trim() ||
                  Number(topupAmount) <= 0 ||
                  topupOutOfRange ||
                  (!isAdmin && topupsBalance < Number(topupAmount))
                }
                className="gap-2 bg-cyan-600 hover:bg-cyan-700 text-white font-extrabold text-sm shadow-md rounded-xl py-2.5"
              >
                <Smartphone className="size-4" />
                {isSubmittingTopup
                  ? "Enviando recarga..."
                  : !isAdmin && topupsBalance < Number(topupAmount)
                    ? "Saldo insuficiente"
                    : topupOutOfRange
                      ? "Monto fuera de rango"
                      : "Enviar Recarga Inmediata"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal: Adicionar Agente a la Red de Super Agente */}
      <AddSubordinateAgentModal
        isOpen={openAddAgentModal}
        onClose={() => setOpenAddAgentModal(false)}
        onSuccess={() => {
          refetchSubAgents();
          refetchSubTxs();
        }}
      />

      {/* Modal: Recargar Saldo a Agente de la Red */}
      <SuperAgentTransferModal
        isOpen={openTransferModal}
        onClose={() => {
          setOpenTransferModal(false);
          setSelectedAgentForTransfer(null);
        }}
        agent={selectedAgentForTransfer}
        superTransfersBalance={transfersBalance}
        superTopupsBalance={topupsBalance}
        isAdmin={isAdmin}
        onSuccess={() => {
          refetchSubAgents();
          refetchWalletTxs();
          void qc.invalidateQueries({ queryKey: ["wallets"] });
        }}
      />
    </div>
  );
}

type Row = {
  id: string;
  reference: string;
  recipient_name: string;
  recipient_phone: string;
  recipient_city: string;
  amount_send: number;
  total_send: number;
  amount_receive: number;
  send_currency: string;
  receive_currency: string;
  origin_country: string;
  destination_country: string;
  delivery_method: string;
  payment_method: string;
  user_id?: string | null;
  agent_id: string | null;
  agent_commission_send: number | null;
  status: string;
  created_at: string;
};

function Section({
  title,
  description,
  rows,
  advance,
  changeStage,
  cancel,
  readOnly,
  isAdmin,
  currentUserId,
  currentPerformerName,
  profilesMap,
  isClaimView,
}: {
  title: string;
  description?: string;
  rows: Row[];
  advance: (id: string, status: TransferStatus, message: string) => Promise<void>;
  changeStage: (id: string, status: TransferStatus) => Promise<void>;
  cancel: (id: string, reason: string) => Promise<void>;
  readOnly?: boolean | undefined;
  isAdmin?: boolean | undefined;
  currentUserId?: string | undefined;
  currentPerformerName?: string | undefined;
  profilesMap?: Map<string, { id: string; full_name: string | null; phone: string | null }> | undefined;
  isClaimView?: boolean | undefined;
}) {
  const getAction = (t: Row) => {
    if (t.status === "awaiting_payment") {
      return { to: "processing" as TransferStatus, label: "Confirmar cobro en efectivo" };
    }
    if (t.status === "processing" || t.status === "paid") {
      return { to: "completed" as TransferStatus, label: "Confirmar entrega completada" };
    }
    return undefined;
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription className="text-xs">{description}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.length === 0 && (
          <div className="py-8 text-center text-sm text-muted-foreground">
            No hay operaciones en esta sección.
          </div>
        )}
        {rows.map((t) => {
          const action = getAction(t);
          const isMyAgentTransfer = t.agent_id === currentUserId || isAdmin;

          return (
            <div
              key={t.id}
              className="flex flex-col gap-3 rounded-2xl border-2 border-slate-200/90 bg-white p-4 transition-all hover:bg-slate-50/80 shadow-2xs sm:flex-row sm:items-center sm:justify-between"
            >
              {/* Información del Destinatario y Origen/Destino */}
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-extrabold text-slate-900 text-sm sm:text-base">
                    {t.recipient_name}
                  </p>
                  <span className="text-xs font-semibold text-slate-500">({t.recipient_city})</span>
                  {t.payment_method === "cash_agent" && (
                    <Badge
                      variant="outline"
                      className="border-emerald-300 text-emerald-800 bg-emerald-50 text-[10px] font-extrabold py-0.5"
                    >
                      💵 Efectivo en Ventanilla
                    </Badge>
                  )}
                </div>

                <p className="text-xs text-slate-500 font-medium flex flex-wrap items-center gap-2">
                  <span className="font-mono font-bold text-slate-800">{t.reference}</span>
                  <span>·</span>
                  <span className="font-semibold text-slate-700">
                    {(t as any).origin_country || t.send_currency || "MX"} → {(t as any).destination_country || t.receive_currency || "HT"}
                  </span>
                  <span>·</span>
                  <span>Entrega: {t.delivery_method}</span>
                  <span>·</span>
                  <span>{shortDate(t.created_at)}</span>
                </p>

                {Number(t.agent_commission_send ?? 0) > 0 && (
                  <p className="text-xs font-black text-emerald-700">
                    Comisión ganada: +{money(Number(t.agent_commission_send), t.send_currency)}
                  </p>
                )}
              </div>

              {/* Montos y Estado */}
              <div className="flex flex-wrap items-center gap-3 sm:justify-end">
                <div className="text-left sm:text-right">
                  <p className="font-black text-slate-900 text-sm sm:text-base font-mono">
                    {money(Number(t.total_send || t.amount_send), t.send_currency)}
                  </p>
                  <p className="text-xs font-bold text-emerald-700">
                    Recibe: {money(Number(t.amount_receive), t.receive_currency)}
                  </p>
                </div>

                <Badge className={STATUS_TONE[t.status as TransferStatus]} variant="secondary">
                  {STATUS_LABEL[t.status as TransferStatus]}
                </Badge>

                <Button
                  size="sm"
                  className="gap-1.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold shadow-xs hover:scale-105 active:scale-95 transition-all border border-emerald-500 text-xs px-3.5"
                  onClick={() => {
                    const senderProfile = t.user_id ? profilesMap?.get(t.user_id) : null;
                    const agentProfile = t.agent_id ? profilesMap?.get(t.agent_id) : null;
                    const performerName = senderProfile
                      ? formatPerformer(senderProfile)
                      : t.user_id === currentUserId
                        ? currentPerformerName
                        : agentProfile
                          ? formatPerformer(agentProfile)
                          : currentPerformerName;
                    const agentName = agentProfile
                      ? formatPerformer(agentProfile)
                      : t.agent_id === currentUserId
                        ? currentPerformerName
                        : null;
                    openTransferReceipt(t, { performerName, agentName });
                  }}
                >
                  <FileText className="size-3.5" />
                  Generar recibo
                </Button>

                {/* Botón de Acción Principal para el Administrador */}
                {!readOnly && action && isAdmin && (
                  <Button
                    size="sm"
                    className="gap-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs shadow-sm rounded-xl"
                    onClick={() => void advance(t.id, action.to, action.label)}
                  >
                    <CheckCircle2 className="size-3.5" />
                    {action.label}
                  </Button>
                )}

                {/* Cambio manual de etapa */}
                {!readOnly && isAdmin && (
                  <Select
                    value={t.status}
                    onValueChange={(value) => void changeStage(t.id, value as TransferStatus)}
                  >
                    <SelectTrigger className="h-8 w-[130px] text-xs">
                      <SelectValue placeholder="Cambiar" />
                    </SelectTrigger>
                    <SelectContent>
                      {ALL_STATUSES.map((s) => (
                        <SelectItem key={s} value={s}>
                          {STATUS_LABEL[s]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}

                {/* Cancelar transacción */}
                {!readOnly &&
                  (isAdmin || isMyAgentTransfer) &&
                  t.status !== "cancelled" &&
                  t.status !== "completed" && (
                    <CancelButton
                      reference={t.reference}
                      onConfirm={(reason) => cancel(t.id, reason)}
                    />
                  )}
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function CancelButton({
  reference,
  onConfirm,
}: {
  reference: string;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button size="sm" variant="destructive" className="h-8 px-2.5 text-xs gap-1">
          <XCircle className="size-3.5" /> Cancelar
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Cancelar el envío {reference}</AlertDialogTitle>
          <AlertDialogDescription>
            Esta acción marcará el envío como cancelado y se registrará en el historial de tu
            agencia.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <Textarea
          placeholder="Motivo de la cancelación (opcional)"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <AlertDialogFooter>
          <AlertDialogCancel onClick={() => setReason("")}>Volver</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              void onConfirm(reason);
              setReason("");
            }}
          >
            Sí, cancelar envío
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  tone = "text-slate-900",
  hint,
}: {
  icon: React.ComponentType<{ className?: string }>;
  label: string;
  value: string;
  tone?: string;
  hint?: string;
}) {
  return (
    <Card className="relative overflow-hidden border-2 border-slate-200/90 bg-white shadow-xs rounded-2xl hover:border-emerald-500/40 transition-all">
      <CardContent className="p-4 space-y-1.5">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold text-slate-600">{label}</p>
          <div className="size-7 rounded-lg bg-slate-100 text-slate-700 grid place-items-center shrink-0">
            <Icon className="size-4" />
          </div>
        </div>
        <p className={`font-display text-2xl font-black tracking-tight ${tone}`}>{value}</p>
        {hint && <p className="text-[11px] font-semibold text-slate-500">{hint}</p>}
      </CardContent>
    </Card>
  );
}
