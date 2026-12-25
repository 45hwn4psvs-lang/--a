-- 0005 (Opus nalaz 11): adresa PFR-a, referenca tajne, okruženje i JID prodajnog mesta nisu podešavanja tenanta.
-- Aplikacija ih zadaje samo pri pravljenju mesta; izmena (npr. zamena sertifikata) je posao administratora baze.

REVOKE UPDATE ON sales_points FROM esir_app;
GRANT UPDATE (code, name, certificate_valid_until, tax_map) ON sales_points TO esir_app;

-- Grubi filter pri upisu; tačan host za produkciju se pri svakom zahtevu proverava prema OID-u sertifikata.
-- NOT VALID: postojeći redovi ne zaustavljaju migraciju (čuvar ih ionako odbija), a novi upisi se proveravaju.
ALTER TABLE sales_points ADD CONSTRAINT sales_points_pfr_url_allowed CHECK (
  (environment = 'sandbox' AND pfr_url ~ '^https://vsdc\.sandbox\.suf\.purs\.gov\.rs/?$')
  OR (environment = 'production'
      AND pfr_url ~ '^https://([a-z0-9-]+\.)+suf\.purs\.gov\.rs/?$'
      AND pfr_url !~ '\.sandbox\.')
) NOT VALID;
