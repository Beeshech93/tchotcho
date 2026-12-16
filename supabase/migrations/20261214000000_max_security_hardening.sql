-- ==============================================================================
-- MIGRACIÓN INTEGRAL DE MÁXIMA SEGURIDAD (POSTGRES / RLS / TRIGGERS / STORAGE)
-- Proyecto: yyvaeapmmvoklofydcpl
-- IMPORTANTE: Ejecutar este script completo en Supabase Dashboard -> SQL Editor -> Run
-- Además en Authentication -> Providers -> Email: activar "Confirm email".
-- ==============================================================================

-- 1. Eliminar cualquier auto-confirmación de cuentas y bloquear dominios de prueba/escáneres
DROP TRIGGER IF EXISTS tr_auto_confirm_user_email ON auth.users;
DROP FUNCTION IF EXISTS public.auto_confirm_user_email();

CREATE OR REPLACE FUNCTION public.block_fake_test_emails()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = auth, public
AS $$
DECLARE
  v_email text := lower(trim(COALESCE(NEW.email, '')));
  v_domain text;
BEGIN
  IF v_email = '' THEN
    RETURN NEW;
  END IF;

  v_domain := split_part(v_email, '@', 2);

  IF v_domain = '' OR v_domain NOT LIKE '%.%' THEN
    RAISE EXCEPTION 'Correo electrónico inválido. Debes usar un correo real.' USING ERRCODE = 'P0001';
  END IF;

  IF v_domain ~ '\.(test|example|invalid|localhost|local|internal)$' THEN
    RAISE EXCEPTION 'No se permiten correos de prueba. Ingresa un correo electrónico real.' USING ERRCODE = 'P0001';
  END IF;

  IF v_domain IN (
    'example.com', 'example.org', 'example.net',
    'test.com', 'test.org', 'test.net', 'teste.com', 'prueba.com', 'fake.com',
    'euploading.com', 'mailhook.dev', 'zq7k2m9x.com',
    'mailinator.com', 'mailinator.net', 'mailinator2.com',
    'guerrillamail.com', 'guerrillamail.org', 'guerrillamail.net', 'guerrillamailblock.com', 'sharklasers.com',
    'yopmail.com', 'yopmail.fr', 'yopmail.net',
    'tempmail.com', 'temp-mail.org', 'temp-mail.io', '10minutemail.com', '10minutemail.net',
    'trashmail.com', 'trashmail.net', 'throwaway.email', 'fakeinbox.com',
    'dispostable.com', 'getnada.com', 'mohmal.com', 'maildrop.cc', 'mailnesia.com',
    'tempail.com', 'tempinbox.com', 'mailsac.com', 'tmpmail.org', 'tmpmail.net'
  ) THEN
    RAISE EXCEPTION 'No se permiten correos temporales, desechables o de prueba.' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_block_fake_test_emails ON auth.users;
CREATE TRIGGER tr_block_fake_test_emails
BEFORE INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.block_fake_test_emails();

-- 2. Bucket de documentos KYC completamente PRIVADO
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 15728640,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
WHERE id = 'kyc-documents';

-- 3. Cerrar admin_get_all_users() y funciones administrativas (quitar acceso anon y auth.uid() IS NULL)
REVOKE ALL ON FUNCTION public.admin_get_all_users() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_get_all_users()
RETURNS TABLE (
  id uuid,
  email text,
  full_name text,
  phone text,
  country text,
  language text,
  kyc_status text,
  created_at timestamptz,
  roles text[],
  wallet_balance_htg numeric,
  wallet_balance_usd numeric,
  wallet_balance_dop numeric
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND (
    auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
    )
  ) THEN
    RAISE EXCEPTION 'Solo administradores autorizados';
  END IF;

  RETURN QUERY
  SELECT
    u.id,
    COALESCE(NULLIF(u.email::text, ''), p.email::text, '')::text AS email,
    COALESCE(NULLIF(p.full_name, ''), u.raw_user_meta_data->>'full_name', split_part(COALESCE(u.email::text, ''), '@', 1), 'Usuario')::text AS full_name,
    COALESCE(NULLIF(p.phone, ''), u.raw_user_meta_data->>'phone', u.phone::text, '')::text AS phone,
    COALESCE(p.country, 'HT')::text AS country,
    COALESCE(p.language, 'es')::text AS language,
    CASE
      WHEN public.is_staff(u.id) THEN 'approved'::text
      ELSE COALESCE(p.kyc_status::text, 'none')::text
    END AS kyc_status,
    u.created_at,
    CASE
      WHEN EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = u.id) THEN
        ARRAY(SELECT DISTINCT ur.role::text FROM public.user_roles ur WHERE ur.user_id = u.id)
      WHEN lower(COALESCE(u.email::text, '')) = 'charlesagency4@gmail.com' THEN
        ARRAY['admin'::text]
      ELSE
        ARRAY['client'::text]
    END AS roles,
    COALESCE((SELECT w.balance FROM public.wallets w WHERE w.user_id = u.id AND w.currency = 'HTG' LIMIT 1), 0)::numeric AS wallet_balance_htg,
    COALESCE((SELECT w.balance FROM public.wallets w WHERE w.user_id = u.id AND w.currency = 'USD' LIMIT 1), 0)::numeric AS wallet_balance_usd,
    COALESCE((SELECT w.balance FROM public.wallets w WHERE w.user_id = u.id AND w.currency = 'DOP' LIMIT 1), 0)::numeric AS wallet_balance_dop
  FROM auth.users u
  LEFT JOIN public.profiles p ON p.id = u.id
  ORDER BY u.created_at DESC;
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_get_all_users() TO service_role;

-- 4. Restringir RPCs de credenciales y sincronización exclusivamente a service_role
REVOKE ALL ON FUNCTION public.get_integration_credentials(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_integration_credential(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_admin_bazik_wallet(uuid, numeric, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_integration_credentials(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_integration_credential(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.sync_admin_bazik_wallet(uuid, numeric, text) TO service_role;

-- 5. PROFILES: impedir auto-aprobación o alteración de kyc_status desde clientes
CREATE OR REPLACE FUNCTION public.prevent_client_kyc_tamper()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_trusted boolean;
BEGIN
  v_is_trusted := (auth.role() = 'service_role') OR EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
  );

  IF NOT v_is_trusted THEN
    IF TG_OP = 'INSERT' AND NEW.kyc_status::text <> 'none' THEN
      INSERT INTO public.security_events (event_type, severity, user_id, detail)
      VALUES ('kyc_self_approve_attempt', 'critical', auth.uid(), jsonb_build_object('op', 'INSERT', 'attempted', NEW.kyc_status));
      RAISE EXCEPTION 'No autorizado para establecer estado KYC.';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.kyc_status IS DISTINCT FROM OLD.kyc_status THEN
      INSERT INTO public.security_events (event_type, severity, user_id, detail)
      VALUES ('kyc_self_approve_attempt', 'critical', auth.uid(), jsonb_build_object('op', 'UPDATE', 'old', OLD.kyc_status, 'attempted', NEW.kyc_status));
      RAISE EXCEPTION 'No autorizado para modificar el estado KYC.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_client_kyc_tamper ON public.profiles;
CREATE TRIGGER trg_prevent_client_kyc_tamper
BEFORE INSERT OR UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.prevent_client_kyc_tamper();

-- 6. KYC_SUBMISSIONS: clientes solo pueden consultar sus propias solicitudes;
--    nunca insertar con status = 'approved' ni actualizar/aprobar desde cliente
CREATE OR REPLACE FUNCTION public.enforce_kyc_submission_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_is_trusted boolean;
BEGIN
  v_is_trusted := (auth.role() = 'service_role') OR EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
  );

  IF NOT v_is_trusted THEN
    IF TG_OP = 'INSERT' THEN
      IF NEW.user_id <> auth.uid() OR NEW.status::text <> 'pending' OR NEW.reviewed_by IS NOT NULL THEN
        INSERT INTO public.security_events (event_type, severity, user_id, detail)
        VALUES ('kyc_self_approve_attempt', 'critical', auth.uid(), jsonb_build_object('table', 'kyc_submissions', 'attempted_status', NEW.status));
        RAISE EXCEPTION 'No autorizado: las solicitudes KYC solo pueden crearse en estado pending.';
      END IF;
    ELSE
      RAISE EXCEPTION 'Solo administradores pueden revisar o modificar solicitudes KYC.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_kyc_submission_integrity ON public.kyc_submissions;
CREATE TRIGGER trg_enforce_kyc_submission_integrity
BEFORE INSERT OR UPDATE ON public.kyc_submissions
FOR EACH ROW
EXECUTE FUNCTION public.enforce_kyc_submission_integrity();

-- 7. Funciones auxiliares SECURITY DEFINER sin recursión sobre user_roles
CREATE OR REPLACE FUNCTION public.is_admin_actor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.role() = 'service_role'
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
    );
$$;

CREATE OR REPLACE FUNCTION public.is_staff_actor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.role() = 'service_role'
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin', 'agent', 'super_agent')
    );
$$;

REVOKE ALL ON FUNCTION public.is_admin_actor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin_actor() TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.is_staff_actor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_staff_actor() TO authenticated, service_role;

-- 8. Limpiar TODAS las políticas RLS anteriores (incluyendo *_all heredadas) en todas las tablas críticas
DO $$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT tablename, policyname
    FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = ANY (ARRAY[
        'profiles',
        'kyc_submissions',
        'user_roles',
        'wallets',
        'wallet_transactions',
        'transfers',
        'transfer_events',
        'topups',
        'security_events',
        'integration_credentials',
        'notifications',
        'crypto_deposits',
        'crypto_withdrawals',
        'exchange_rates',
        'topup_rates',
        'crypto_assets'
      ])
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END $$;

-- 9. PROFILES & KYC_SUBMISSIONS
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "profiles_select_strict" ON public.profiles
FOR SELECT TO authenticated
USING (id = auth.uid() OR public.is_staff_actor());

CREATE POLICY "profiles_insert_own" ON public.profiles
FOR INSERT TO authenticated
WITH CHECK (id = auth.uid());

CREATE POLICY "profiles_update_own_or_admin" ON public.profiles
FOR UPDATE TO authenticated
USING (id = auth.uid() OR public.is_admin_actor())
WITH CHECK (id = auth.uid() OR public.is_admin_actor());

ALTER TABLE public.kyc_submissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "kyc_select_own_or_admin" ON public.kyc_submissions
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

CREATE POLICY "kyc_insert_own_pending" ON public.kyc_submissions
FOR INSERT TO authenticated
WITH CHECK (
  user_id = auth.uid()
  AND status::text = 'pending'
  AND reviewed_by IS NULL
);

CREATE POLICY "kyc_update_admin_only" ON public.kyc_submissions
FOR UPDATE TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());

-- 10. USER_ROLES: solo lectura propia o admin (mutaciones únicamente via service_role)
ALTER TABLE public.user_roles ENABLE ROW LEVEL SECURITY;
CREATE POLICY "user_roles_select_own_or_admin" ON public.user_roles
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

-- 11. WALLETS & WALLET_TRANSACTIONS: solo lectura para clientes; únicamente service_role modifica saldos
ALTER TABLE public.wallets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wallets_select_own_or_admin" ON public.wallets
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

-- Permitir creación inicial de billetera en 0 desde auth.tsx solo si balance = 0
CREATE POLICY "wallets_insert_zero_only" ON public.wallets
FOR INSERT TO authenticated
WITH CHECK (user_id = auth.uid() AND balance = 0);

ALTER TABLE public.wallet_transactions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "wallet_tx_select_own_or_admin" ON public.wallet_transactions
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

-- 12. TRANSFERS, TRANSFER_EVENTS & TOPUPS: bloquear por completo INSERT/UPDATE/DELETE directo desde el cliente
--     (todas las transferencias y recargas pasan por Server Functions firmadas con service_role)
ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "transfers_select_own_or_staff" ON public.transfers
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR agent_id = auth.uid() OR public.is_staff_actor());

ALTER TABLE public.transfer_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "transfer_events_select_own_or_staff" ON public.transfer_events
FOR SELECT TO authenticated
USING (
  public.is_staff_actor()
  OR EXISTS (
    SELECT 1 FROM public.transfers t
    WHERE t.id = transfer_id AND (t.user_id = auth.uid() OR t.agent_id = auth.uid())
  )
);

ALTER TABLE public.topups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "topups_select_own_or_admin" ON public.topups
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

-- 13. NOTIFICATIONS, SECURITY_EVENTS & INTEGRATION_CREDENTIALS
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
CREATE POLICY "notifications_select_own" ON public.notifications
FOR SELECT TO authenticated
USING (user_id = auth.uid());

CREATE POLICY "notifications_update_own" ON public.notifications
FOR UPDATE TO authenticated
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());

ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "security_events_admin_only" ON public.security_events
FOR SELECT TO authenticated
USING (public.is_admin_actor());

ALTER TABLE public.integration_credentials ENABLE ROW LEVEL SECURITY;
CREATE POLICY "integration_credentials_admin_only" ON public.integration_credentials
FOR ALL TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());

-- 14. CRYPTO & TABLAS DE TASAS / CONFIGURACIÓN
ALTER TABLE public.crypto_deposits ENABLE ROW LEVEL SECURITY;
CREATE POLICY "crypto_deposits_select_own_or_admin" ON public.crypto_deposits
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

CREATE POLICY "crypto_deposits_insert_own_pending" ON public.crypto_deposits
FOR INSERT TO authenticated
WITH CHECK (user_id = auth.uid() AND status::text = 'pending');

CREATE POLICY "crypto_deposits_admin_modify" ON public.crypto_deposits
FOR UPDATE TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());

ALTER TABLE public.crypto_withdrawals ENABLE ROW LEVEL SECURITY;
CREATE POLICY "crypto_withdrawals_select_own_or_admin" ON public.crypto_withdrawals
FOR SELECT TO authenticated
USING (user_id = auth.uid() OR public.is_admin_actor());

CREATE POLICY "crypto_withdrawals_admin_modify" ON public.crypto_withdrawals
FOR UPDATE TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());

ALTER TABLE public.exchange_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "exchange_rates_public_read" ON public.exchange_rates
FOR SELECT TO anon, authenticated
USING (true);

CREATE POLICY "exchange_rates_admin_write" ON public.exchange_rates
FOR ALL TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());

ALTER TABLE public.topup_rates ENABLE ROW LEVEL SECURITY;
CREATE POLICY "topup_rates_public_read" ON public.topup_rates
FOR SELECT TO anon, authenticated
USING (true);

CREATE POLICY "topup_rates_admin_write" ON public.topup_rates
FOR ALL TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());

ALTER TABLE public.crypto_assets ENABLE ROW LEVEL SECURITY;
CREATE POLICY "crypto_assets_public_read" ON public.crypto_assets
FOR SELECT TO anon, authenticated
USING (true);

CREATE POLICY "crypto_assets_admin_write" ON public.crypto_assets
FOR ALL TO authenticated
USING (public.is_admin_actor())
WITH CHECK (public.is_admin_actor());
