import { Printer } from 'lucide-react';
import { Order, OrderSample } from '../../lib/types';
import { ATLAS_SHIP_TO } from '../../lib/shippingLabel';
import { formatDate, formatDateTime } from '../../lib/utils';
import { LAB_PRINT_PACK_ENABLED } from '../../lib/labFeatures';
import { orderedVialCount } from '../../lib/orderCatalog';
import { downloadZebraPrintPack } from '../../lib/zebraLabels';
import { parseSampleMetadata } from '../../lib/coaPanels';

interface Props {
  order: Order;
  sample: OrderSample;
  accession?: string | null;
  receivedBy?: string;
  className?: string;
}

/**
 * One-click print pack: one sticker per vial plus a sample sticker.
 * Each label is LIMS ID, lot, product name, date, and a QR code, scaled to the sticker.
 * "Zebra" downloads the same stickers as a ZPL file for a Zebra label printer.
 * Gated by LAB_PRINT_PACK_ENABLED — flip that flag to hide without deleting.
 */
export default function PrintPackButton({
  order,
  sample,
  accession,
  receivedBy,
  className = '',
}: Props) {
  if (!LAB_PRINT_PACK_ENABLED) return null;

  const code = (accession || sample.accession_number || '').trim().toUpperCase();
  const name = sample.display_name || sample.sample_name;
  const lot = (parseSampleMetadata(sample.metadata).batch_number || '').trim();
  const vials = Math.max(
    1,
    Number(sample.vial_count) || 0,
    orderedVialCount(sample) || 0,
  );

  function printPack() {
    if (!code) {
      window.alert('Assign a LIMS ID before printing vial labels.');
      return;
    }

    const origin = window.location.origin;
    const printedOn = formatDate(new Date().toISOString());
    const scanUrl = `${origin}/verify?slug=${encodeURIComponent(code)}`;
    const qrSrc = qrImageUrl(scanUrl, 280);
    const labelCount = vials + 1;
    const labels = Array.from({ length: labelCount }, () => `
      <section class="label-page">
        <article class="label">
          <div class="copy">
            <p class="line"><span class="k">LIMS ID</span><span class="v mono">${escapeHtml(code)}</span></p>
            <p class="line"><span class="k">Lot</span><span class="v mono">${escapeHtml(lot || '—')}</span></p>
            <p class="line product"><span class="k">Product</span><span class="v">${escapeHtml(name)}</span></p>
            <p class="line"><span class="k">Date</span><span class="v">${escapeHtml(printedOn)}</span></p>
          </div>
          <img class="qr" src="${qrSrc}" alt="QR ${escapeHtml(code)}" />
        </article>
      </section>`).join('');

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Print pack · ${escapeHtml(code)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: ui-sans-serif, system-ui, sans-serif; color: #111; margin: 16px; }
    h1 { font-size: 16px; margin: 0 0 4px; }
    h2 { font-size: 13px; margin: 18px 0 8px; text-transform: uppercase; letter-spacing: .08em; color: #444; }
    .muted { color: #666; font-size: 12px; }
    .sheet { page: receipt; page-break-after: always; border: 1px solid #ccc; padding: 16px; border-radius: 8px; margin-bottom: 16px; }
    .label-page {
      page: label;
      width: 3.5in;
      height: 1.4in;
      page-break-after: always;
      break-after: page;
      overflow: hidden;
      margin: 0 0 12px;
    }
    .label {
      width: 3.5in;
      height: 1.4in;
      box-sizing: border-box;
      display: flex;
      align-items: stretch;
      gap: 0.08in;
      padding: 0.07in 0.08in 0.07in 0.1in;
      overflow: hidden;
      background: #fff;
      border: 1px solid #111;
    }
    .copy {
      flex: 1 1 auto;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: center;
      gap: 0.03in;
      font-size: 22px;
      line-height: 1.15;
    }
    .line {
      margin: 0;
      display: flex;
      gap: 0.06in;
      align-items: baseline;
      min-width: 0;
      white-space: nowrap;
    }
    .k {
      flex: 0 0 0.72in;
      font-size: 0.78em;
      font-weight: 700;
      letter-spacing: 0.02em;
      text-transform: uppercase;
      color: #111;
    }
    .v {
      min-width: 0;
      font-weight: 800;
      white-space: nowrap;
    }
    .product .v {
      font-size: 1.35em;
      line-height: 1;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 0.01em; }
    .qr { flex: 0 0 auto; width: 1.15in; height: 1.15in; align-self: center; object-fit: contain; background: #fff; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    td { padding: 4px 0; vertical-align: top; }
    td:first-child { width: 140px; color: #555; }
    @page { margin: 0.4in; }
    @page label { size: 3.5in 1.4in; margin: 0; }
    @page receipt { size: letter; margin: 0.5in; }
    @media print {
      body { margin: 0; background: #fff; }
      .sheet { border: none; margin: 0; padding: 0; }
      .label-page { margin: 0; }
      .label { border: none; }
      .no-print { display: none !important; }
    }
  </style>
</head>
<body>
  <p class="muted no-print">Print pack for ${escapeHtml(code)} — ${labelCount} label${labelCount === 1 ? '' : 's'}, each 3.5 × 1.4 in. Text shrinks to fit the sticker. Wait for the QR codes, then use Print.</p>
  <p class="no-print" style="margin:8px 0 16px">
    <button type="button" onclick="window.print()" style="padding:8px 14px;font-weight:700;cursor:pointer">Print labels</button>
  </p>

  ${labels}

  <section class="sheet">
    <h2 class="no-print">Receiving receipt</h2>
    <h1>${escapeHtml(order.order_number)}</h1>
    <p class="muted">Received ${escapeHtml(formatDateTime(new Date().toISOString()))}${receivedBy ? ` · by ${escapeHtml(receivedBy)}` : ''}</p>
    <table>
      <tr><td>Company</td><td>${escapeHtml(order.company_name || '—')}</td></tr>
      <tr><td>Sample</td><td>${escapeHtml(name)}</td></tr>
      <tr><td>Lot</td><td>${escapeHtml(lot || '—')}</td></tr>
      <tr><td>LIMS ID</td><td>${escapeHtml(code)}</td></tr>
      <tr><td>Vials</td><td>${vials}</td></tr>
      <tr><td>Ship to</td><td>${escapeHtml(ATLAS_SHIP_TO.name)}<br/>${escapeHtml(ATLAS_SHIP_TO.line1)}<br/>${escapeHtml(`${ATLAS_SHIP_TO.city}, ${ATLAS_SHIP_TO.state} ${ATLAS_SHIP_TO.zip}`)}</td></tr>
      ${order.shipping_label_id ? `<tr><td>Prepaid label</td><td>${escapeHtml(order.shipping_label_id)}</td></tr>` : ''}
    </table>
  </section>

  <script>
    (function () {
      function ready() {
        var imgs = Array.prototype.slice.call(document.images || []);
        return Promise.all(imgs.map(function (img) {
          if (img.complete) return Promise.resolve();
          return new Promise(function (resolve) {
            img.onload = img.onerror = function () { resolve(); };
          });
        }));
      }
      function overflows(copy) {
        if (copy.scrollHeight > copy.clientHeight + 1) return true;
        var lines = copy.querySelectorAll('.line');
        for (var i = 0; i < lines.length; i++) {
          if (lines[i].scrollWidth > copy.clientWidth + 1) return true;
        }
        return false;
      }
      function fitCopy(copy) {
        // Start large, like the redesigned sticker, and shrink only when a line would run off the label.
        var size = 22;
        copy.style.fontSize = size + 'px';
        var guard = 0;
        while (overflows(copy) && size > 9 && guard < 60) {
          size -= 0.4;
          copy.style.fontSize = size + 'px';
          guard++;
        }
      }
      ready().then(function () {
        Array.prototype.forEach.call(document.querySelectorAll('.copy'), fitCopy);
        setTimeout(function () { window.print(); }, 250);
      });
    })();
  </script>
</body>
</html>`;

    // Do not use noopener — modern browsers return null and the pack never opens.
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank', 'width=920,height=720');
    if (!win) {
      URL.revokeObjectURL(url);
      window.alert('Allow pop-ups for atlasanalyticlab.com to print the pack.');
      return;
    }
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  function downloadZebra() {
    if (!code) {
      window.alert('Assign a LIMS ID before printing vial labels.');
      return;
    }
    downloadZebraPrintPack(
      {
        code,
        sampleName: name,
        companyName: order.company_name || '',
        orderNumber: order.order_number,
        vialCount: vials,
        lot: lot || undefined,
        verifyBaseUrl: window.location.origin,
      },
      `${code || order.order_number}-zebra`,
    );
  }

  return (
    <span className="inline-flex flex-wrap gap-2">
      <button
        type="button"
        onClick={printPack}
        className={`btn-outline text-xs py-1.5 gap-1 ${className}`}
        title={`Print ${vials + 1} labels: LIMS ID, lot, product, date, and QR`}
      >
        <Printer size={12} /> Print pack
      </button>
      <button
        type="button"
        onClick={downloadZebra}
        className={`btn-outline text-xs py-1.5 gap-1 ${className}`}
        title="Download the same labels as a Zebra (ZPL) file"
      >
        <Printer size={12} /> Zebra labels
      </button>
    </span>
  );
}

function qrImageUrl(data: string, size: number): string {
  return `https://api.qrserver.com/v1/create-qr-code/?size=${size}x${size}&data=${encodeURIComponent(data)}&bgcolor=ffffff&color=000000&margin=1`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
