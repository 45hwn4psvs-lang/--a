-- 0011: odluke operatera (accept / reject) uz live_ ključ traže poseban, operatorski ključ. Oznaka se zadaje samo
-- pri pravljenju ključa; aplikacija posle toga sme samo da ga preimenuje ili opozove.
ALTER TABLE api_keys ADD COLUMN operator boolean NOT NULL DEFAULT false;
REVOKE UPDATE ON api_keys FROM esir_app;
GRANT UPDATE (name, revoked_at, last_used_at) ON api_keys TO esir_app;
