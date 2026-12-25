// Javni API fiskalnog jezgra (PROMPT-izrada-jezgra §3). Memorijski portovi su u `./testing`.

// Domen
export type { Firma, ResenjePU, EmostMesto, MinimaxMesto, FiskalnoMesto } from './domen/fiskalno-mesto.js';
export { jeZakljucano } from './domen/fiskalno-mesto.js';
export type { Pravilo } from './domen/pravilo.js';
export { ZA_PREGLED, jeSveOstalo } from './domen/pravilo.js';
export type { ZahtevZaRacun, StavkaZahteva, PlacanjeZahteva, Kupac } from './domen/zahtev.js';
export type { ZapisRacuna, ZapisToka, PokusajSlanja, IdentitetPfr, OdlukaOperatera } from './domen/zapis.js';
export type { AvansniLanac, DokumentLanca, StanjeLanca, UvozAvansa } from './domen/avans.js';
export type {
  VrstaRacuna,
  Transakcija,
  PimOznaka,
  PoreskaOznakaPU,
  Stopa,
  PoreskaStopa,
  PoreskeStope,
  Kanal,
  Stampa,
  StanjeObrade,
  StatusRacuna,
  RazlogZaPregled,
  RazlogZaPregledKod,
  PorezPoOznaci,
  Placanje,
} from './domen/tipovi.js';
export { VrstaPlacanja, PIM_OZNAKE, statusIzStanja } from './domen/tipovi.js';
export type { Para } from './domen/novac.js';
export { izBigInt } from './domen/novac.js';
export { para, NULA, parseDinari, uDecimalni, uTekst, saberi, oduzmi } from './domen/novac.js';
export type { Kolicina } from './domen/kolicina.js';
export { kolicina, JEDAN_KOMAD, parseKolicina, uDecimalnuKolicinu } from './domen/kolicina.js';
export { FiskalnaGreska, jeFiskalnaGreska, type KodGreske } from './domen/greske.js';

// Podešavanje i rutiranje
export { proveriPodesavanje, zahtevajIspravnoPodesavanje, type ProblemPodesavanja, type RezultatProvere } from './domen/podesavanje.js';
export { izaberiFiskalnoMesto, type UlazRutiranja, type RezultatRutiranja } from './rutiranje/pravila.js';
export type { TabelaPimUPU } from './mapiranje/poreske-oznake.js';
export type { TabelaPlacanja, RezimPlacanja } from './mapiranje/placanja.js';
export type { Tabele, PripremljenRacun, PripremljenaStavka, Referenca, PlacenoAvansom } from './racun/sastavljanje.js';

// Servis
export {
  FiscalService,
  type OpcijeServisa,
  type PosaoObilaska,
  type Podesavanje,
  type OpcijeIzdavanja,
  type OpcijeRefundacije,
  type UplataAvansa,
  type ZatvaranjeAvansa,
  type PovracajAvansa,
  type IshodObrade,
  type IshodOporavka,
  type IshodNaknadneProvere,
  type StanjeFiskalizacije,
  type StanjeMesta,
  type Upozorenje,
} from './servis/fiscal-service.js';
export type { StavkaRefundacije } from './servis/refundacija.js';
export { stanjeLanca, starostDana, zbiroviAvansa, type PresekLanca, type ZbiroviAvansa } from './servis/avansni-lanac.js';
export { odgovaraFilteru, normalizujZaPretragu, zbirRacuna, type FilterRacuna, type Stranica, type RezultatPretrage, type ZbirRacuna, type Potpis } from './servis/pretraga.js';
export { razduziZalihe, type Magacin } from './servis/zalihe.js';

// Provajderi i PFR
export type { FiscalProvider, StanjeVeze, RezultatPripreme } from './provajderi/fiscal-provider.js';
export { TaxCoreProvider, type TaxCoreOpcije } from './provajderi/taxcore-provider.js';
export { MinimaxProvider } from './provajderi/minimax-provider.js';
export type { PfrConnector, StatusPFR, RezultatPFR, KlasaIshoda, IshodPoziva, IshodProvere } from './pfr/pfr-connector.js';
export { VpfrConnector, type VpfrOpcije } from './pfr/vpfr-connector.js';
export { LpfrConnector } from './pfr/lpfr-connector.js';

// Portovi (implementira e-most)
export { HttpGreska, type HttpPort, type HttpZahtev, type HttpOdgovor } from './portovi/http.js';
export type { SecretStore, TajneMesta } from './portovi/tajne.js';
export type { Logger, Polja } from './portovi/log.js';
export type { Skladiste, Rezervacija, BrojacRacuna } from './portovi/skladiste.js';
export type { Outbox, Dogadjaj, VrstaDogadjaja } from './portovi/outbox.js';
export type { Clock } from './portovi/sat.js';
export type { CertificateReader, PodaciSertifikata } from './portovi/sertifikat.js';
export type { MinimaxPort, IshodMinimaxa, IzdatUMinimaxu, ProveraUMinimaxu } from './portovi/minimax.js';
