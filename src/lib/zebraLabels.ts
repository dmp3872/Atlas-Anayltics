/**
 * Zebra (ZPL) print pack: LIMS ID sticker + one label per vial.
 *
 * Template values — replace once the lab confirms the printer model and label stock.
 * dpi: 203 (most desktop Zebras, e.g. ZD421d) or 300 (ZD421t-300, ZT411-300).
 */
export const ZEBRA_CONFIG = {
  dpi: 203,
  limsLabel: { widthIn: 2, heightIn: 1 },
  vialLabel: { widthIn: 1.25, heightIn: 0.5 },
  /** Copies of the LIMS ID sticker per sample (e.g. bag + intake sheet). */
  limsCopies: 1,
};

export type ZebraPackInput = {
  code: string;
  sampleName: string;
  companyName: string;
  orderNumber: string;
  vialCount: number;
  lot?: string;
  /** Origin used for QR verify links, e.g. https://atlasanalyticlab.com */
  verifyBaseUrl?: string;
};

function dots(inches: number): number {
  return Math.round(inches * ZEBRA_CONFIG.dpi);
}

/** ZPL treats ^ and ~ as commands; strip them and keep ASCII so every printer font renders it. */
function zplText(value: string, maxChars: number): string {
  const clean = (value || '')
    .replace(/[\^~]/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}.` : clean;
}

function verifyUrl(input: ZebraPackInput, vialNo?: string): string {
  const base = (input.verifyBaseUrl || 'https://atlasanalyticlab.com').replace(/\/$/, '');
  const code = encodeURIComponent(input.code || '');
  if (vialNo) {
    return `${base}/verify?slug=${code}&vial=${encodeURIComponent(vialNo)}`;
  }
  return `${base}/verify?slug=${code}`;
}

function printedOn(): string {
  return new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** LIMS ID, lot, product, and date, with type sized to the remaining width beside the QR. */
function fittedLabelZpl(
  input: ZebraPackInput,
  size: { widthIn: number; heightIn: number },
  copies = 1,
): string {
  const w = dots(size.widthIn);
  const h = dots(size.heightIn);
  const m = Math.max(4, Math.round(Math.min(w, h) * 0.06));
  const qrMag = Math.max(2, Math.min(7, Math.floor((h - m * 2) / 28)));
  const qrDots = qrMag * 24;
  const textW = Math.max(36, w - qrDots - m * 3);
  const lines = [
    zplText(`LIMS ${input.code || 'PENDING'}`, 42),
    zplText(`LOT ${input.lot || '-'}`, 42),
    zplText(input.sampleName || 'Sample', 64),
    zplText(printedOn(), 24),
  ];
  const longest = Math.max(...lines.map(line => line.length), 1);
  let font = Math.floor((h - m * 2 - (lines.length - 1) * 2) / lines.length);
  while (font > 10 && longest * font * 0.52 > textW) font -= 1;
  font = Math.max(10, Math.min(font, Math.floor(h * 0.28)));
  const step = font + 2;
  const block = step * lines.length;
  const top = Math.max(m, Math.round((h - block) / 2));
  const fields = lines.map((line, index) =>
    `^FO${m},${top + index * step}^A0N,${font},${font}^FD${line}^FS`,
  );
  return [
    '^XA',
    '^CI28',
    `^PW${w}`,
    `^LL${h}`,
    `^PQ${Math.max(1, copies)}`,
    ...fields,
    `^FO${w - qrDots - m},${Math.max(m, Math.round((h - qrDots) / 2))}^BQN,2,${qrMag}^FDQA,${verifyUrl(input)}^FS`,
    '^XZ',
  ].join('\n');
}

export function buildZebraPrintPack(input: ZebraPackInput): string {
  const total = Math.max(1, input.vialCount || 1);
  const lims = fittedLabelZpl(input, ZEBRA_CONFIG.limsLabel, ZEBRA_CONFIG.limsCopies);
  const vials = Array.from({ length: total }, () => fittedLabelZpl(input, ZEBRA_CONFIG.vialLabel));
  return [lims, ...vials].join('\n');
}

export function downloadZebraPrintPack(input: ZebraPackInput, fileStem: string): void {
  const zpl = buildZebraPrintPack(input);
  const blob = new Blob([zpl], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${fileStem.replace(/[^A-Za-z0-9_-]+/g, '_') || 'print-pack'}.zpl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
