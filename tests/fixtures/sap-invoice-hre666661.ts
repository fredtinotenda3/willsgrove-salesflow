import type { InvoiceReading } from "@/lib/invoice-documents/reading";

/**
 * Milestone 50 -- the values printed on a real SAP fiscal tax invoice supplied by Willsgrove (HRE666661, 2 pages,
 * scanned on a Ricoh copier: no text layer). Typed from the document. Personal and bank details are left out.
 */
const L = (lineNumber: number, itemCode: string, description: string, quantity: string, unit: string, unitPrice: string, vat: string, lineTotal: string) => ({
  lineNumber, itemCode, description, quantity, unit, unitPrice, discount: "0.00", vat, lineTotal, confidence: 0.95,
});

export const HRE666661: InvoiceReading = {
  documentType: "FISCAL_TAX_INVOICE",
  invoiceNumber: "HRE666661",
  invoiceDate: "22/12/2026",
  reference: "221096",
  vendorInvoiceNumber: "221096",
  customerCode: "HREC0D682",
  customerName: "TM Supermarkets (Pvt) Ltd - Gweru",
  customerAddress: "194 Mutare Road, Msasa, Msasa, Harare",
  currency: "USD",
  subTotal: "1631.88",
  discountTotal: "0.00",
  vatTotal: "2.82",
  total: "1634.70",
  fiscalVerificationCode: "0C7C-AE58-F701-F9C0",
  pageCount: 2,
  lines: [
    L(1, "0618", "Apples Fuji 1.5Kg", "80.00", "PKT", "2.75", "0.00", "220.00"),
    L(2, "0602", "Apples C/Pink Econo (1.5Kg Pa", "80.00", "PKT", "2.70", "0.00", "216.00"),
    L(3, "0668", "Apples Top Red Mk4 18Kg Box", "3.00", "BOX", "41.40", "0.00", "124.20"),
    L(4, "0664", "Apples Top Red E/P 1.5Kg", "40.00", "PKT", "3.40", "0.00", "136.00"),
    L(5, "0150", "Broccoli Pnt 300G", "100.00", "PNT", "1.20", "0.00", "120.00"),
    L(6, "0200", "Carrots Local Pnt 500G", "100.00", "PNT", "0.60", "0.00", "60.00"),
    L(7, "0393", "Fresh - Farm Selection 400G S", "10.00", "PKT", "2.50", "0.00", "25.00"),
    L(8, "0777", "Ginger Punnet 300G", "20.00", "PNT", "0.91", "2.82", "21.00"),
    L(9, "0553", "Grapes Black Pnt 500G", "50.00", "PNT", "2.95", "0.00", "147.50"),
    L(10, "0558", "Grapes R/Seedless 500G Pnt", "50.00", "PNT", "2.70", "0.00", "135.00"),
    L(11, "0566", "Grapes White Pnt 500G", "20.00", "PNT", "2.70", "0.00", "54.00"),
    L(12, "0192", "Lettuce Head", "100.00", "EA", "0.75", "0.00", "75.00"),
    L(13, "0555", "Grapes Mixed 500G Pnt", "50.00", "PNT", "2.30", "0.00", "115.00"),
    L(14, "0683", "Pears Forelle Mk6 12.5Kg Box", "4.00", "BOX", "32.50", "0.00", "130.00"),
    L(15, "0302", "Pepper Yellow Pnt 300G", "30.00", "PNT", "0.70", "0.00", "21.00"),
    L(16, "0170", "Cabbage Red Head", "70.00", "EA", "0.50", "0.00", "35.00"),
  ],
  warnings: [],
};
