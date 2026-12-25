-- 0012: sertifikat (referenca na tajnu), JID i adresa PFR-a se ne menjaju dok prodajno mesto ima nerazrešene
-- račune: GET po njihovim RequestId-evima važi samo pod identitetom kojim su poslati.
CREATE FUNCTION sales_points_guard_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public
AS $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM receipts r
   WHERE r.organization_id = OLD.organization_id AND (r.store = OLD.id::text OR r.fiscal_place_id = OLD.id::text)
     AND (r.state IN ('RECEIVED', 'SUBMITTING', 'NOT_FISCALIZED', 'OUTCOME_UNKNOWN', 'RECONCILING')
       OR (r.state = 'ZA_PREGLED' AND r.attempts > 0));
  IF n > 0 THEN
    RAISE EXCEPTION 'sales_points: % nerazrešenih računa; sertifikat, JID i adresa PFR-a se ne menjaju', n
      USING ERRCODE = 'ES003';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sales_points_guard_identity BEFORE UPDATE ON sales_points
  FOR EACH ROW WHEN (OLD.secret_ref IS DISTINCT FROM NEW.secret_ref OR OLD.jid IS DISTINCT FROM NEW.jid OR OLD.pfr_url IS DISTINCT FROM NEW.pfr_url)
  EXECUTE FUNCTION sales_points_guard_identity();

-- Vlasnik funkcije je esir_system (vidi račune svih tenanta, bez obzira na to ko menja mesto).
GRANT CREATE ON SCHEMA public TO esir_system;
ALTER FUNCTION sales_points_guard_identity() OWNER TO esir_system;
REVOKE CREATE ON SCHEMA public FROM esir_system;
