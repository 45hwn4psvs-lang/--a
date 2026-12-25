-- Uloge ESIR servisa. Pokreće ga administrator baze (ne aplikacija), jednom po klasteru; idempotentno.
--
--   esir_owner  vlasnik šeme i migracija; NIJE superuser, nema BYPASSRLS (i na njega važi FORCE RLS).
--   esir_app    uloga aplikacije (api i worker); NIJE vlasnik ni jedne tabele, nema BYPASSRLS.
--   esir_system uloga bez prijave; vlasnik dve SECURITY DEFINER funkcije (prijava API ključa, pregled posla workera)
--               i jedina na koju važe politike "system_read". Nema BYPASSRLS ni pravo na prijavu.
--
-- Lozinke se ovde ne postavljaju: u produkciji ih postavlja administrator (ALTER ROLE ... PASSWORD),
-- a lokalni test-klaster koristi "trust" autentifikaciju samo na 127.0.0.1.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'esir_owner') THEN
    CREATE ROLE esir_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'esir_app') THEN
    CREATE ROLE esir_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'esir_system') THEN
    CREATE ROLE esir_system NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  ALTER ROLE esir_owner NOSUPERUSER NOBYPASSRLS;
  ALTER ROLE esir_app NOSUPERUSER NOBYPASSRLS;
  ALTER ROLE esir_system NOLOGIN NOSUPERUSER NOBYPASSRLS;
END
$$;

-- Vlasnik šeme mora moći da postavi esir_system za vlasnika funkcija (ALTER FUNCTION ... OWNER TO), ali NE sme
-- da nasledi njegova prava: inače bi se politike "system_read" primenjivale i na njega.
GRANT esir_system TO esir_owner WITH INHERIT FALSE, SET TRUE;
