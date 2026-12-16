-- ==============================================================================
-- MIGRACIÓN: EXIGIR CORREOS REALES VERIFICADOS Y BLOQUEAR CUENTAS DE PRUEBA
-- Proyecto: yyvaeapmmvoklofydcpl
-- Ejecutar en Supabase Dashboard -> SQL Editor -> Click 'Run'
-- Además, verificar en Authentication -> Providers -> Email que "Confirm email" esté ACTIVADO.
-- ==============================================================================

-- 1. Eliminar el trigger anterior que auto-confirmaba correos sin verificación real
DROP TRIGGER IF EXISTS tr_auto_confirm_user_email ON auth.users;
DROP FUNCTION IF EXISTS public.auto_confirm_user_email();

-- 2. Bloquear dominios de prueba, temporales o desechables directamente en PostgreSQL
--    (protege incluso si un bot intenta llamar directo a la API REST de Supabase Auth)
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

  -- Bloquear TLDs reservados (RFC 2606)
  IF v_domain ~ '\.(test|example|invalid|localhost|local|internal)$' THEN
    RAISE EXCEPTION 'No se permiten correos de prueba. Ingresa un correo electrónico real.' USING ERRCODE = 'P0001';
  END IF;

  -- Bloquear dominios temporales, desechables y de prueba conocidos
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
    RAISE EXCEPTION 'No se permiten correos temporales, desechables o de prueba. Usa un correo electrónico real.' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS tr_block_fake_test_emails ON auth.users;
CREATE TRIGGER tr_block_fake_test_emails
BEFORE INSERT ON auth.users
FOR EACH ROW
EXECUTE FUNCTION public.block_fake_test_emails();
