-- 0009: avansni lanac mora da ima prodajno mesto, jer mu 0008 okruženje određuje po njemu. Lanac bez mesta je
-- ostao 'production' bez osnova; migracija tada staje, a mesto ili okruženje ispravlja administrator.
ALTER TABLE advance_chains NO FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_points NO FORCE ROW LEVEL SECURITY;
DO $$
DECLARE
  n integer;
BEGIN
  SELECT count(*) INTO n FROM advance_chains c
   WHERE NOT EXISTS (
     SELECT 1 FROM sales_points s
      WHERE s.organization_id = c.organization_id AND s.id::text = c.payload->>'fiskalnoMestoId');
  IF n > 0 THEN
    RAISE EXCEPTION 'advance_chains: % lanaca nema prodajno mesto; okruženje ne može da se odredi', n;
  END IF;
END
$$;
ALTER TABLE advance_chains FORCE ROW LEVEL SECURITY;
ALTER TABLE sales_points FORCE ROW LEVEL SECURITY;
