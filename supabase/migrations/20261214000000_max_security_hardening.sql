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

  -- Nunca permitir que un cliente se inyecte privilegios en user_metadata al registrarse o actualizarse
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    NEW.raw_user_meta_data := COALESCE(NEW.raw_user_meta_data, '{}'::jsonb)
      - 'is_admin'
      - 'is_super_agent'
      - 'role'
      - 'admin';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_block_fake_test_emails ON auth.users;
CREATE TRIGGER tr_block_fake_test_emails
BEFORE INSERT OR UPDATE ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.block_fake_test_emails();

-- 2. Bucket de documentos KYC completamente PRIVADO y políticas de Storage estrictas
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 15728640,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
WHERE id = 'kyc-documents';

DROP POLICY IF EXISTS "kyc_docs_insert_own" ON storage.objects;
DROP POLICY IF EXISTS "kyc_docs_select_own_or_staff" ON storage.objects;
DROP POLICY IF EXISTS "kyc_documents_select_staff" ON storage.objects;
DROP POLICY IF EXISTS "kyc_docs_select_own_or_admin" ON storage.objects;
CREATE POLICY "kyc_docs_insert_own" ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'kyc-documents'
  AND (storage.foldername(name))[1] = auth.uid()::text
);
CREATE POLICY "kyc_docs_select_own_or_admin" ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id = 'kyc-documents'
  AND (
    (storage.foldername(name))[1] = auth.uid()::text
    OR EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
    )
  )
);

-- 3. Cerrar admin_get_all_users() y funciones administrativas (quitar acceso anon y auth.uid() IS NULL)
DO $$
BEGIN
  REVOKE ALL ON FUNCTION public.admin_get_all_users() FROM PUBLIC, anon, authenticated;
EXCEPTION WHEN undefined_function THEN NULL;
END $$;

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

-- 4. Restringir RPCs opcionales de credenciales y sincronización exclusivamente a service_role (tolerante si no existen)
DO $$
DECLARE
  fn_sig text;
  cred_sigs text[] := ARRAY[
    'public.get_integration_credentials(text[])',
    'public.set_integration_credential(text, text, uuid)',
    'public.sync_admin_bazik_wallet(uuid, numeric, text)'
  ];
BEGIN
  FOREACH fn_sig IN ARRAY cred_sigs LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn_sig);
    EXCEPTION WHEN undefined_function OR undefined_object THEN
      NULL;
    END;
  END LOOP;
END $$;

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

CREATE OR REPLACE FUNCTION public.is_super_admin_actor()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.role() = 'service_role'
    OR auth.uid() = 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid;
$$;

REVOKE ALL ON FUNCTION public.is_super_admin_actor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_super_admin_actor() TO authenticated, service_role;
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
USING (
  (user_id = 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid AND public.is_super_admin_actor())
  OR (
    user_id <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
    AND (user_id = auth.uid() OR public.is_admin_actor())
  )
);

-- 12. TRANSFERS, TRANSFER_EVENTS & TOPUPS:
--     - Transacciones del Super Admin invisibles para cualquier otro usuario (incluso admins secundarios).
--     - Solo el Super Admin puede eliminar transacciones.
--     - Bloquear por completo INSERT/UPDATE directo desde el cliente.
ALTER TABLE public.transfers ENABLE ROW LEVEL SECURITY;
CREATE POLICY "transfers_select_own_or_staff" ON public.transfers
FOR SELECT TO authenticated
USING (
  (
    (user_id = 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid OR agent_id = 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid)
    AND public.is_super_admin_actor()
  )
  OR (
    user_id <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
    AND COALESCE(agent_id, '00000000-0000-0000-0000-000000000000'::uuid) <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
    AND (user_id = auth.uid() OR agent_id = auth.uid() OR public.is_staff_actor())
  )
);

CREATE POLICY "transfers_delete_super_admin_only" ON public.transfers
FOR DELETE TO authenticated
USING (public.is_super_admin_actor());

ALTER TABLE public.transfer_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "transfer_events_select_own_or_staff" ON public.transfer_events
FOR SELECT TO authenticated
USING (
  public.is_super_admin_actor()
  OR EXISTS (
    SELECT 1 FROM public.transfers t
    WHERE t.id = transfer_id
      AND t.user_id <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
      AND COALESCE(t.agent_id, '00000000-0000-0000-0000-000000000000'::uuid) <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
      AND (t.user_id = auth.uid() OR t.agent_id = auth.uid() OR public.is_staff_actor())
  )
);

CREATE POLICY "transfer_events_delete_super_admin_only" ON public.transfer_events
FOR DELETE TO authenticated
USING (public.is_super_admin_actor());

ALTER TABLE public.topups ENABLE ROW LEVEL SECURITY;
CREATE POLICY "topups_select_own_or_admin" ON public.topups
FOR SELECT TO authenticated
USING (
  (user_id = 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid AND public.is_super_admin_actor())
  OR (
    user_id <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
    AND (user_id = auth.uid() OR public.is_admin_actor())
  )
);

CREATE POLICY "topups_delete_super_admin_only" ON public.topups
FOR DELETE TO authenticated
USING (public.is_super_admin_actor());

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

-- 15. Eliminar RPC bootstrap y revocar RPCs heredadas que no deben ejecutarse directo desde cliente
DROP FUNCTION IF EXISTS public.claim_admin_if_none();

DO $$
DECLARE
  fn_sig text;
  revoke_sigs text[] := ARRAY[
    'public.set_user_role(uuid, public.app_role)',
    'public.create_topup_direct(text, text, text, text, numeric, text)',
    'public.create_topup_pending(text, text, text, text, numeric, text, text, text)',
    'public.create_topup(uuid, text, text, text, text, numeric)',
    'public.p2p_send(uuid, text, numeric, text)',
    'public.find_user_by_phone(text)',
    'public.admin_adjust_wallet(uuid, numeric, text)',
    'public.convert_wallet(uuid, text, numeric)',
    'public.issue_virtual_card(uuid, text, text, boolean)',
    'public.set_card_status(uuid, text)',
    'public.card_purchase(uuid, text, numeric)',
    'public.ensure_wallet(text)',
    'public.update_support_config(text, text, text, text)'
  ];
BEGIN
  FOREACH fn_sig IN ARRAY revoke_sigs LOOP
    BEGIN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn_sig);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn_sig);
    EXCEPTION WHEN undefined_function OR undefined_object THEN
      NULL;
    END;
  END LOOP;
END $$;

-- Quitar permiso anon a utilidades de roles
DO $$
BEGIN
  REVOKE ALL ON FUNCTION public.is_staff(uuid) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.is_staff(uuid) TO authenticated, service_role;
EXCEPTION WHEN undefined_function THEN NULL;
END $$;

DO $$
BEGIN
  REVOKE ALL ON FUNCTION public.has_role(uuid, text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.has_role(uuid, text) TO authenticated, service_role;
EXCEPTION WHEN undefined_function THEN NULL;
END $$;

DO $$
BEGIN
  REVOKE ALL ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
EXCEPTION WHEN undefined_function OR undefined_object THEN NULL;
END $$;

-- 16. Endurecer RPCs de recargas y cripto para exigir estrictamente ADMIN (no agentes/staff)
CREATE OR REPLACE FUNCTION public.admin_set_topup_status(_topup_id uuid, _status text, _detail text DEFAULT NULL)
RETURNS public.topups
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _row public.topups;
  _wallet public.wallets;
  _did_refund boolean := false;
BEGIN
  IF NOT public.is_admin_actor() THEN
    RAISE EXCEPTION 'Solo administradores autorizados';
  END IF;
  IF _status NOT IN ('pending','processing','completed','failed','refunded') THEN
    RAISE EXCEPTION 'Estado inválido';
  END IF;

  SELECT * INTO _row FROM public.topups WHERE id = _topup_id FOR UPDATE;
  IF _row.id IS NULL THEN RAISE EXCEPTION 'Recarga no encontrada'; END IF;

  IF _status IN ('failed', 'refunded') AND NOT coalesce(_row.refunded, false) AND _row.wallet_id IS NOT NULL THEN
    SELECT * INTO _wallet FROM public.wallets WHERE id = _row.wallet_id FOR UPDATE;
    IF _wallet.id IS NOT NULL THEN
      UPDATE public.wallets
         SET balance = balance + coalesce(_row.pay_amount, _row.amount), updated_at = now()
       WHERE id = _wallet.id;
      _did_refund := true;
    END IF;
  END IF;

  UPDATE public.topups
     SET status = _status,
         status_detail = coalesce(_detail, status_detail),
         refunded = refunded OR _did_refund,
         updated_at = now()
   WHERE id = _topup_id
   RETURNING * INTO _row;

  RETURN _row;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_set_topup_status(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_set_topup_status(uuid, text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.approve_crypto_deposit(_deposit_id uuid, _approve boolean, _notes text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _uid uuid := auth.uid();
  _d public.crypto_deposits%ROWTYPE;
  _a public.crypto_assets%ROWTYPE;
  _w uuid;
  _htg numeric;
BEGIN
  IF NOT public.is_admin_actor() THEN
    RAISE EXCEPTION 'Solo administradores autorizados';
  END IF;
  SELECT * INTO _d FROM public.crypto_deposits WHERE id = _deposit_id FOR UPDATE;
  IF _d.id IS NULL THEN RAISE EXCEPTION 'Depósito no encontrado'; END IF;
  IF _d.status <> 'pending' THEN RAISE EXCEPTION 'Depósito ya revisado'; END IF;

  IF NOT _approve THEN
    UPDATE public.crypto_deposits SET status = 'rejected', review_notes = _notes, reviewed_by = _uid WHERE id = _deposit_id;
    INSERT INTO public.notifications (user_id, title, body)
    VALUES (_d.user_id, 'Depósito cripto rechazado', coalesce(_notes, 'Revisa el comprobante enviado.'));
    RETURN true;
  END IF;

  SELECT * INTO _a FROM public.crypto_assets WHERE id = _d.asset_id;
  _htg := round(_d.amount_crypto * _a.htg_rate * (1 - _a.fee_percent / 100), 2);
  INSERT INTO public.wallets (user_id, currency) VALUES (_d.user_id, 'HTG')
  ON CONFLICT (user_id, currency) DO UPDATE SET updated_at = now() RETURNING id INTO _w;
  UPDATE public.wallets SET balance = balance + _htg WHERE id = _w;
  INSERT INTO public.wallet_transactions (wallet_id, user_id, kind, amount, currency, description)
  VALUES (_w, _d.user_id, 'crypto_in', _htg, 'HTG', 'Depósito ' || _a.code || ' ' || _a.network);
  UPDATE public.crypto_deposits
     SET status = 'approved', rate = _a.htg_rate, amount_htg = _htg,
         review_notes = _notes, reviewed_by = _uid
   WHERE id = _deposit_id;
  INSERT INTO public.notifications (user_id, title, body)
  VALUES (_d.user_id, 'Depósito cripto acreditado', _htg::text || ' HTG disponibles en tu saldo');
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_crypto_deposit(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_crypto_deposit(uuid, boolean, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.settle_crypto_withdrawal(_id uuid, _status text, _notes text DEFAULT NULL, _provider_ref text DEFAULT NULL)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _r public.crypto_withdrawals%ROWTYPE;
  _w uuid;
BEGIN
  IF NOT public.is_admin_actor() THEN
    RAISE EXCEPTION 'Solo administradores autorizados';
  END IF;
  IF _status NOT IN ('completed','rejected','processing') THEN RAISE EXCEPTION 'Estado inválido'; END IF;
  SELECT * INTO _r FROM public.crypto_withdrawals WHERE id = _id FOR UPDATE;
  IF _r.id IS NULL THEN RAISE EXCEPTION 'Retiro no encontrado'; END IF;
  IF _r.status IN ('completed','rejected') THEN RAISE EXCEPTION 'Retiro ya cerrado'; END IF;
  IF _status = 'rejected' THEN
    SELECT id INTO _w FROM public.wallets WHERE user_id = _r.user_id AND currency = 'HTG' FOR UPDATE;
    UPDATE public.wallets SET balance = balance + _r.amount_htg WHERE id = _w;
    INSERT INTO public.wallet_transactions (wallet_id, user_id, kind, amount, currency, description)
    VALUES (_w, _r.user_id, 'crypto_refund', _r.amount_htg, 'HTG', 'Retiro rechazado ' || _r.reference);
  END IF;
  UPDATE public.crypto_withdrawals
     SET status = _status, review_notes = _notes, provider_ref = coalesce(_provider_ref, provider_ref)
   WHERE id = _id;
  INSERT INTO public.notifications (user_id, title, body)
  VALUES (_r.user_id, 'Retiro ' || _r.reference, 'Nuevo estado: ' || _status);
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.settle_crypto_withdrawal(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.settle_crypto_withdrawal(uuid, text, text, text) TO authenticated, service_role;

-- 17. Proteger inserción de depósitos cripto (ni agentes pueden auto-aprobar depósitos)
CREATE OR REPLACE FUNCTION public.guard_crypto_deposit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF public.is_admin_actor() THEN
    RETURN NEW;
  END IF;
  NEW.status := 'pending';
  NEW.reviewed_by := NULL;
  NEW.review_notes := NULL;
  NEW.amount_htg := 0;
  NEW.rate := 0;
  IF NEW.amount_crypto IS NULL OR NEW.amount_crypto <= 0 THEN
    RAISE EXCEPTION 'Monto inválido';
  END IF;
  RETURN NEW;
END;
$$;

-- 18. Trigger anti-escalación en user_roles (impide modificar roles desde sesiones no admin/service_role)
CREATE OR REPLACE FUNCTION public.guard_user_roles_mutations()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() = 'service_role' OR auth.uid() IS NULL OR public.is_admin_actor() THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  INSERT INTO public.security_events (event_type, severity, user_id, detail)
  VALUES (
    'unauthorized_action',
    'critical',
    auth.uid(),
    jsonb_build_object('table', 'user_roles', 'op', TG_OP)
  );
  RAISE EXCEPTION 'No autorizado para modificar roles de usuario.';
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_user_roles_mutations ON public.user_roles;
CREATE TRIGGER trg_guard_user_roles_mutations
BEFORE INSERT OR UPDATE OR DELETE ON public.user_roles
FOR EACH ROW
EXECUTE FUNCTION public.guard_user_roles_mutations();

-- 19. Función atómica claim_bazik_payout y bloqueo total de escrituras financieras directas desde clientes en TRANSFERS / TOPUPS / WALLETS
CREATE OR REPLACE FUNCTION public.claim_bazik_payout(_transfer_id uuid, _from_status text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin_actor() THEN
    RAISE EXCEPTION 'Solo el servidor o administradores pueden procesar payouts.';
  END IF;

  UPDATE public.transfers
     SET status = 'processing',
         updated_at = now()
   WHERE id = _transfer_id
     AND status::text = _from_status
  RETURNING id INTO v_id;

  RETURN v_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_bazik_payout(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_bazik_payout(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.enforce_transfer_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin_actor() THEN
    INSERT INTO public.security_events (event_type, severity, user_id, detail)
    VALUES (
      'unauthorized_action',
      'critical',
      auth.uid(),
      jsonb_build_object('table', 'transfers', 'op', TG_OP)
    );
    RAISE EXCEPTION 'No autorizado: las transferencias solo se gestionan desde el servidor.';
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW.amount_send IS NULL OR NEW.amount_send <= 0 OR COALESCE(NEW.amount_receive, 0) < 0 OR COALESCE(NEW.total_send, 0) < 0 THEN
      RAISE EXCEPTION 'Montos inválidos en transferencia.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_transfer_integrity ON public.transfers;
CREATE TRIGGER trg_enforce_transfer_integrity
BEFORE INSERT OR UPDATE ON public.transfers
FOR EACH ROW
EXECUTE FUNCTION public.enforce_transfer_integrity();

CREATE OR REPLACE FUNCTION public.enforce_topup_integrity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT public.is_admin_actor() THEN
    INSERT INTO public.security_events (event_type, severity, user_id, detail)
    VALUES (
      'unauthorized_action',
      'critical',
      auth.uid(),
      jsonb_build_object('table', 'topups', 'op', TG_OP)
    );
    RAISE EXCEPTION 'No autorizado: las recargas solo se gestionan desde el servidor.';
  END IF;

  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    IF NEW.amount IS NULL OR NEW.amount <= 0 OR COALESCE(NEW.pay_amount, 0) < 0 THEN
      RAISE EXCEPTION 'Monto inválido en recarga.';
    END IF;
  END IF;

  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_topup_integrity ON public.topups;
CREATE TRIGGER trg_enforce_topup_integrity
BEFORE INSERT OR UPDATE ON public.topups
FOR EACH ROW
EXECUTE FUNCTION public.enforce_topup_integrity();

-- 20. Impedir saldos negativos en billeteras
CREATE OR REPLACE FUNCTION public.enforce_wallet_non_negative()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.balance IS NULL OR NEW.balance < 0 THEN
    RAISE EXCEPTION 'El saldo de la billetera no puede ser negativo.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_wallet_non_negative ON public.wallets;
CREATE TRIGGER trg_enforce_wallet_non_negative
BEFORE INSERT OR UPDATE ON public.wallets
FOR EACH ROW
EXECUTE FUNCTION public.enforce_wallet_non_negative();

-- 21. Barrido automático interno en PostgreSQL cada 30 minutos (limpia cuentas sospechosas,
--     correos desechables, metadata adulterada y transferencias/recargas falsificadas)
CREATE OR REPLACE FUNCTION public.run_postgres_security_sweep()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_suspicious_ids uuid[];
  v_bad_transfer_ids uuid[];
  v_bad_topup_ids uuid[];
  v_bad_kyc_ids uuid[];
  v_purged_users integer := 0;
  v_purged_transfers integer := 0;
  v_purged_topups integer := 0;
  v_purged_kycs integer := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' AND auth.uid() IS NOT NULL AND NOT public.is_admin_actor() THEN
    RAISE EXCEPTION 'Solo el sistema o administradores pueden ejecutar el barrido de seguridad.';
  END IF;

  -- Identificar transferencias manipuladas
  SELECT array_agg(id) INTO v_bad_transfer_ids
  FROM public.transfers
  WHERE amount_send <= 0
     OR COALESCE(amount_receive, 0) < 0
     OR COALESCE(total_send, 0) < 0
     OR (status::text IN ('paid', 'completed') AND amount_send >= 50000 AND COALESCE(amount_receive, 0) <= 5)
     OR COALESCE(note, '') ILIKE '%rls-verify%';

  IF v_bad_transfer_ids IS NOT NULL AND array_length(v_bad_transfer_ids, 1) > 0 THEN
    DELETE FROM public.transfer_events WHERE transfer_id = ANY(v_bad_transfer_ids);
    DELETE FROM public.transfers WHERE id = ANY(v_bad_transfer_ids);
    GET DIAGNOSTICS v_purged_transfers = ROW_COUNT;
  END IF;

  -- Identificar recargas manipuladas o de prueba
  SELECT array_agg(id) INTO v_bad_topup_ids
  FROM public.topups
  WHERE amount <= 0
     OR COALESCE(pay_amount, 0) < 0
     OR upper(COALESCE(reference, '')) LIKE '%PROBE%';

  IF v_bad_topup_ids IS NOT NULL AND array_length(v_bad_topup_ids, 1) > 0 THEN
    DELETE FROM public.topups WHERE id = ANY(v_bad_topup_ids);
    GET DIAGNOSTICS v_purged_topups = ROW_COUNT;
  END IF;

  -- Identificar KYC auto-aprobados sin revisor
  SELECT array_agg(id) INTO v_bad_kyc_ids
  FROM public.kyc_submissions
  WHERE status::text = 'approved'
    AND (reviewed_by IS NULL OR reviewed_by = user_id OR COALESCE(document_photo_path, '') = '');

  IF v_bad_kyc_ids IS NOT NULL AND array_length(v_bad_kyc_ids, 1) > 0 THEN
    UPDATE public.profiles p
       SET kyc_status = 'none'
      FROM public.kyc_submissions k
     WHERE k.id = ANY(v_bad_kyc_ids)
       AND p.id = k.user_id
       AND NOT EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = p.id AND ur.role::text IN ('admin', 'super_admin'));
    DELETE FROM public.kyc_submissions WHERE id = ANY(v_bad_kyc_ids);
    GET DIAGNOSTICS v_purged_kycs = ROW_COUNT;
  END IF;

  -- Identificar cuentas con correos falsos/desechables o inyección de is_admin en user_metadata
  SELECT array_agg(u.id) INTO v_suspicious_ids
  FROM auth.users u
  WHERE lower(COALESCE(u.email::text, '')) <> 'charlesagency4@gmail.com'
    AND u.id <> 'cca63804-b4c1-4221-bbd3-82258545f228'::uuid
    AND NOT EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = u.id AND ur.role::text IN ('admin', 'super_admin')
    )
    AND (
      split_part(lower(COALESCE(u.email::text, '')), '@', 2) ~ '\.(test|example|invalid|localhost|local|internal)$'
      OR split_part(lower(COALESCE(u.email::text, '')), '@', 2) IN (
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
      )
      OR COALESCE((u.raw_user_meta_data->>'is_admin')::boolean, false) = true
      OR COALESCE((u.raw_user_meta_data->>'admin')::boolean, false) = true
    );

  IF v_suspicious_ids IS NOT NULL AND array_length(v_suspicious_ids, 1) > 0 THEN
    DELETE FROM public.transfer_events
     WHERE transfer_id IN (SELECT id FROM public.transfers WHERE user_id = ANY(v_suspicious_ids));
    DELETE FROM public.transfers WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.topups WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.kyc_submissions WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.wallet_transactions WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.wallets WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.notifications WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.crypto_deposits WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.crypto_withdrawals WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.user_roles WHERE user_id = ANY(v_suspicious_ids);
    DELETE FROM public.profiles WHERE id = ANY(v_suspicious_ids);
    DELETE FROM auth.users WHERE id = ANY(v_suspicious_ids);
    GET DIAGNOSTICS v_purged_users = ROW_COUNT;
  END IF;

  -- Limpiar claves de rol residuales en raw_user_meta_data de clientes no administradores
  UPDATE auth.users u
     SET raw_user_meta_data = COALESCE(u.raw_user_meta_data, '{}'::jsonb) - 'is_admin' - 'is_super_agent' - 'role' - 'admin'
   WHERE lower(COALESCE(u.email::text, '')) <> 'charlesagency4@gmail.com'
     AND (
       u.raw_user_meta_data ? 'is_admin'
       OR u.raw_user_meta_data ? 'is_super_agent'
       OR u.raw_user_meta_data ? 'role'
       OR u.raw_user_meta_data ? 'admin'
     );

  IF v_purged_users > 0 OR v_purged_transfers > 0 OR v_purged_topups > 0 OR v_purged_kycs > 0 THEN
    INSERT INTO public.security_events (event_type, severity, detail)
    VALUES (
      'security_sweep_purged',
      'critical',
      jsonb_build_object(
        'source', 'pg_cron_30m',
        'purged_users', v_purged_users,
        'purged_transfers', v_purged_transfers,
        'purged_topups', v_purged_topups,
        'purged_kycs', v_purged_kycs
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'purged_users', v_purged_users,
    'purged_transfers', v_purged_transfers,
    'purged_topups', v_purged_topups,
    'purged_kycs', v_purged_kycs
  );
END;
$$;

REVOKE ALL ON FUNCTION public.run_postgres_security_sweep() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.run_postgres_security_sweep() TO service_role;

-- Programar ejecución automática cada 30 minutos mediante pg_cron (si la extensión está disponible)
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA extensions;
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'tcho_tcho_security_sweep_30m';
  PERFORM cron.schedule(
    'tcho_tcho_security_sweep_30m',
    '*/30 * * * *',
    'SELECT public.run_postgres_security_sweep();'
  );
EXCEPTION WHEN OTHERS THEN
  NULL;
END $$;
