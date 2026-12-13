// Lažni odgovori PFR-a. Oblik po TaxCore v3; nazivi polja su TODO(sandbox).
export const LOZINKA = 'LAZNA-LOZINKA-TEST';
export const PAK = 'LAZNI-PAK-TEST';
export const PFX = new Uint8Array([1, 2, 3, 4]);

export const ZURNAL = '============ ФИСКАЛНИ РАЧУН ============\r\nПИБ:                           100000000\r\n======== КРАЈ ФИСКАЛНОГ РАЧУНА =========\r\n';

export function odgovorIzdat(p: Record<string, unknown> = {}) {
  return {
    requestedBy: 'AB12CD34',
    sdcDateTime: '2026-12-12T14:32:07.123+01:00',
    invoiceCounter: '1043/1052ПП',
    invoiceCounterExtension: 'ПП',
    invoiceNumber: 'AB12CD34-AB12CD34-1043',
    taxItems: [{ categoryType: 0, label: 'Ђ', amount: 5033.33, rate: 20, categoryName: 'ECAL' }],
    verificationUrl: 'https://suf.purs.gov.rs/v/?vl=TEST',
    verificationQRCode: 'R0lGODlh',
    journal: ZURNAL,
    messages: 'Успешно',
    signedBy: 'AB12CD34',
    totalCounter: 1052,
    transactionTypeCounter: 1043,
    totalAmount: 30200,
    ...p,
  };
}

export const ODGOVOR_STATUS = {
  sdcDateTime: '2026-12-12T14:30:00+01:00',
  gsc: ['0000'],
  allTaxRates: [
    {
      validFrom: '2026-01-01T00:00:00+01:00',
      groupId: 6,
      taxCategories: [
        { name: 'ECAL', categoryType: 0, taxRates: [{ rate: 20, label: 'Ђ' }, { rate: 10, label: 'Е' }], orderId: 1 },
        { name: 'N-TAX', categoryType: 0, taxRates: [{ rate: 0, label: 'А' }], orderId: 2 },
      ],
    },
  ],
};
