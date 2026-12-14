-- ==============================================================================
-- MIGRACIÓN DE MÁXIMA SEGURIDAD (RLS, RPCs y Storage)
-- Proyecto: yyvaeapmmvoklofydcpl
-- ==============================================================================

-- 1. Asegurar que el bucket de documentos KYC sea completamente PRIVADO
UPDATE storage.buckets
SET
  public = false,
  file_size_limit = 15728640,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'application/pdf']
WHERE id = 'kyc-documents';

-- 2. Cerrar el hueco en admin_get_all_users() (antes permitía auth.uid() IS NULL y ejecución por anon)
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
  IF auth.uid() IS NULL AND auth.role() IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  IF auth.role() IS DISTINCT FROM 'service_role' AND NOT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role::text IN ('admin', 'super_admin')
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

-- 3. Restringir RPCs sensibles de credenciales y billeteras exclusivamente a service_role / administradores
REVOKE ALL ON FUNCTION public.get_integration_credentials(text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_integration_credential(text, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sync_admin_bazik_wallet(uuid, numeric, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_integration_credentials(text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.set_integration_credential(text, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.sync_admin_bazik_wallet(uuid, numeric, text) TO service_role;

-- 4. Bloquear edición directa de saldos en wallets y wallet_transactions desde el navegador
DROP POLICY IF EXISTS "wallets_all_staff" ON public.wallets;
DROP POLICY IF EXISTS "wallets_select_own" ON public.wallets;
DROP POLICY IF EXISTS "wallets_select_own_or_admin" ON public.wallets;

CREATE POLICY "wallets_select_own_or_admin" ON public.wallets
FOR SELECT TO authenticated
USING (
  user_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
  )
);

-- Solo service_role puede modificar saldos en wallets y wallet_transactions
DROP POLICY IF EXISTS "wallet_tx_select_own_or_admin" ON public.wallet_transactions;
CREATE POLICY "wallet_tx_select_own_or_admin" ON public.wallet_transactions
FOR SELECT TO authenticated
USING (
  user_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
  )
);

-- 5. Bloquear lectura o modificación de user_roles e integration_credentials desde clientes anónimos o normales
ALTER TABLE IF EXISTS public.integration_credentials ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "integration_credentials_admin_only" ON public.integration_credentials;
CREATE POLICY "integration_credentials_admin_only" ON public.integration_credentials
FOR ALL TO authenticated
USING (
  EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
  )
)
WITH CHECK (
  EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
  )
);

-- 6. Impedir que un usuario modifique su propio kyc_status desde el cliente
CREATE OR REPLACE FUNCTION public.prevent_client_kyc_tamper()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.kyc_status IS DISTINCT FROM OLD.kyc_status THEN
    IF auth.role() IS DISTINCT FROM 'service_role' AND NOT EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid() AND ur.role::text IN ('admin', 'super_admin')
    ) THEN
      INSERT INTO public.security_events (event_type, severity, user_id, detail)
      VALUES (
        'kyc_self_approve_attempt',
        'critical',
        auth.uid(),
        jsonb_build_object('old_status', OLD.kyc_status, 'attempted_status', NEW.kyc_status)
      );
      RAISE EXCEPTION 'No autorizado para modificar el estado KYC.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_client_kyc_tamper ON public.profiles;
CREATE TRIGGER trg_prevent_client_kyc_tamper
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.prevent_client_kyc_tamper();
