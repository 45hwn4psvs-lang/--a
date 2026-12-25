-- 0008: avansni lanac pripada okruženju (test_ = sandbox, live_ = produkcija). Ista porudžbina sme da ima po jedan
-- lanac u svakom; bez ovoga bi sandbox avans zauzeo porudžbinu produkciji i obrnuto.

ALTER TABLE advance_chains ADD COLUMN environment text NOT NULL DEFAULT 'production'
  CHECK (environment IN ('sandbox', 'production'));

-- FORCE RLS važi i za vlasnika, pa se za popunjavanje privremeno skida (ista transakcija).
ALTER TABLE advance_chains NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_points NO FORCE ROW LEVEL SECURITY;
UPDATE advance_chains c SET environment = s.environment
  FROM sales_points s
 WHERE s.organization_id = c.organization_id AND s.id::text = c.payload->>'fiskalnoMestoId';
ALTER TABLE advance_chains FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_points FORCE ROW LEVEL SECURITY;

ALTER TABLE advance_chains DROP CONSTRAINT advance_chains_pkey;
ALTER TABLE advance_chains DROP CONSTRAINT advance_chains_organization_id_order_ref_key;
ALTER TABLE advance_chains ADD CONSTRAINT advance_chains_pkey PRIMARY KEY (organization_id, environment, id);
ALTER TABLE advance_chains ADD CONSTRAINT advance_chains_order_uq UNIQUE (organization_id, environment, order_ref);
