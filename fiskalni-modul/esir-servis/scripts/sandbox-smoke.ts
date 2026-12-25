// Opt-in provera protiv pravog sandbox-a Poreske uprave: izdaje JEDAN račun za obuku (Training) preko jezgra.
//   npm run sandbox:smoke
// Potrebno: ESIR_SANDBOX_ENV=<putanja do fajla sa tajnama> (ESIR_SANDBOX_PFX, _PFX_LOZINKA, _PAK, _JID).
// Opciono: ESIR_EXTRA_CA_FILES (PEM/DER, zarezom). Iza proxy-ja: HTTPS_PROXY i NODE_USE_ENV_PROXY=1.
// Adresa je samo sandbox (čuvar odbija druge), a PFR uid mora biti jednak ESIR_SANDBOX_JID.
// ESIR broj ide iz ESIR_IB/ESIR_VERZIJA (bez njih probna vrednost), da se proveri da li ga PFR prima i štampa.
// Ne koristi bazu. Ispisuje SAMO broj računa, brojač i da li je ESIR broj u žurnalu; tajne i odgovor PFR-a se nikad ne ispisuju.
import { FiscalService, FiskalnaGreska, HttpGreska, kolicina, para, ZA_PREGLED, type EmostMesto, type Podesavanje, type Pravilo, type TabelaPimUPU, type Tabele } from '@e-most/fiskalno-jezgro';
import { MemorijskiLog, MemorijskiOutbox, MemorijskoSkladiste, PomerljiviSat } from '@e-most/fiskalno-jezgro/testing';
import { readFile } from 'node:fs/promises';
import { CuvarPfrPort, SANDBOX_PFR_HOST } from '../src/ports/cuvar-pfr-port.js';
import { EsirBrojPort } from '../src/ports/esir-broj-port.js';
import { FileSecretStore, parsirajEnvFajl } from '../src/ports/file-secret-store.js';
import { vpfrUrlIzSertifikata } from '../src/ports/pfx-sertifikat.js';
import { NodeHttpsPort, ucitajCa } from '../src/ports/node-https-port.js';
import { TajneZaPfr } from '../src/ports/tajne-za-pfr.js';
import { NACINI_PLACANJA } from '../src/fiskal/fiscal-factory.js';
import { TaxCoreProvider, VpfrConnector } from '@e-most/fiskalno-jezgro';

function odustani(poruka: string): never {
  process.stderr.write(`sandbox:smoke nije uspeo: ${poruka}\n`);
  process.exit(1);
}

const envFajl = process.env.ESIR_SANDBOX_ENV;
if (!envFajl) odustani('ESIR_SANDBOX_ENV nije postavljen.');
const url = `https://${SANDBOX_PFR_HOST}`;
const esirBroj = `${process.env.ESIR_IB ?? '000'}/${process.env.ESIR_VERZIJA ?? '0.0.0-smoke'}`;

try {
  const ca = await Promise.all((process.env.ESIR_EXTRA_CA_FILES ?? '').split(',').map((s) => s.trim()).filter(Boolean).map(ucitajCa));
  const jid = parsirajEnvFajl(await readFile(envFajl, 'utf8')).get('ESIR_SANDBOX_JID');
  if (!jid) odustani('ESIR_SANDBOX_JID nije u fajlu sa tajnama.');
  const veze = new EsirBrojPort(new NodeHttpsPort(ca.length ? { dodatniCa: ca } : {}), esirBroj, 'sandbox');
  const http = new CuvarPfrPort(veze, { okruzenje: 'sandbox', jid }, vpfrUrlIzSertifikata);
  const tajne = new TajneZaPfr(new FileSecretStore(envFajl));
  const log = new MemorijskiLog(); // zapisi ostaju u memoriji; ništa se ne ispisuje
  const sat = new PomerljiviSat(new Date());
  const skladiste = new MemorijskoSkladiste();

  const mesto: EmostMesto = {
    id: 'sandbox-smoke',
    naziv: 'Sandbox smoke',
    firma: { pib: '000000000', naziv: 'SMOKE' },
    sistem: 'emost',
    poslovniProstor: 'SMOKE',
    uredjaj: 'SMOKE-1',
    pfr: 'v-pfr',
    okruzenje: 'proba',
    sertifikatRef: 'sandbox',
    vpfrUrl: url,
    jid,
  };
  let pim: TabelaPimUPU = {};
  const taxCore = new TaxCoreProvider({
    skladiste,
    http,
    tajne,
    log,
    sat,
    konektor: (m) => new VpfrConnector({ mesto: m as EmostMesto, http, tajne, log, sad: () => sat.sad(), timeoutMs: 90_000 }),
  });
  // Oznake poreskih stopa dolaze iz PFR-a: prvo se čita status, pa se stopa od 20% (inače prva pozitivna) mapira na S20.
  const veza = await taxCore.proveriVezu(mesto);
  if (!veza.ok || !veza.stope) odustani(`PFR ne odgovara na status (veza, sertifikat ili PAK)${veza.greska ? `: ${veza.greska}` : ''}.`);
  const pozitivne = veza.stope.stope.filter((s) => s.stopa > 0);
  const izabrana = pozitivne.find((s) => s.stopa === 2000) ?? pozitivne[0];
  if (!izabrana) odustani('PFR nije vratio nijednu pozitivnu poresku stopu.');
  pim = { S20: izabrana.oznaka } as TabelaPimUPU;

  const pravila: Pravilo[] = [
    { redniBroj: 1, prodavnica: mesto.id, cilj: mesto.id, stampa: 'a4', vaziOd: new Date(0) },
    { redniBroj: 100_000, cilj: ZA_PREGLED, stampa: 'a4', vaziOd: new Date(0) },
  ];
  const tabele: Tabele = { pim, placanja: NACINI_PLACANJA, rezim: 'standardni' };
  const podesavanje: Podesavanje = { mesta: [mesto], pravila, tabele };
  const servis = new FiscalService({
    skladiste,
    outbox: new MemorijskiOutbox(),
    sat,
    log,
    podesavanje: async () => podesavanje,
    emost: taxCore,
    magacin: () => 'emost',
  });

  const zapis = await servis.izdaj({
    kljucIdempotentnosti: `smoke-${Date.now()}`,
    prodavnica: mesto.id,
    kanal: 'rucno',
    porudzbina: 'SMOKE-1',
    vremeOdluke: sat.sad(),
    kasir: 'Smoke Test',
    stavke: [{ naziv: 'Probna stavka kom', kolicina: kolicina(1000), cena: para(10000), pimOznaka: 'S20' }],
    placanja: [{ naziv: 'card', iznos: para(10000) }],
    ocekivaniIznos: para(10000),
  });
  if (zapis.stanje !== 'FISCALIZED' || !zapis.rezultat) {
    odustani(`račun nije izdat (stanje ${zapis.stanje}${zapis.razlozi[0] ? `, razlog ${zapis.razlozi[0].kod}` : ''}).`);
  }
  if (zapis.vrsta !== 'Training') odustani(`očekivan je Training, a dobijeno je ${zapis.vrsta}.`);
  process.stdout.write(`invoiceNumber=${zapis.rezultat.pfrBroj}\ncounter=${zapis.rezultat.brojac}\nesirNumberInJournal=${zapis.rezultat.journal.includes(esirBroj)}\n`);
} catch (e) {
  // Poruke nose samo vrstu i fazu, nikad zaglavlja, telo ni putanje.
  if (e instanceof HttpGreska) odustani(`${e.faza}, ${e.vrsta}: ${e.message}`);
  if (e instanceof FiskalnaGreska) odustani(`${e.kod}`);
  odustani(e instanceof Error ? e.name : 'nepoznata greška');
}
