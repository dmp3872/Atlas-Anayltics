import { supabase } from './supabase';
import { COA, PanelResult } from './types';
import { coaWorkflowStage } from './coaWorkflow';
import {
  ENDOTOXIN_SPEC_EU_ML,
  HEAVY_METAL_NAMES,
  HEAVY_METAL_PASS_RESULT,
  HEAVY_METAL_USP_SPECS,
  HeavyMetalName,
  AssayPassState,
  computeAssayAveragesFromPanels,
  formatEndotoxinResult,
  endotoxinPanelName,
  heavyMetalsEmptyDefaults,
  heavyMetalsPassDefaults,
  parseAssayPassState,
  SterilityMethod,
  STERILITY_METHOD_LABELS,
  sterilitySpecLabel,
  sterilityPanelName,
  formatSterilityPendingResult,
  formatSterilityFinalResult,
  parseSterilityProjectedCompletion,
  resolveSterilityResultEnteredAt,
  sterilityResultEnteredAtFromSummary,
  formatCoaDecimal,
  resolveCasNumber,
  looksLikeCasNumber,
  phPanelName,
  PH_SPEC_LABEL,
  formatPhResult,
  phPassFromResult,
  isPhPanel,
  benzylPqPanelName,
  formatBenzylPqResult,
  formatBenzylPurity,
  benzylPqPassFromResult,
  isBenzylPqPanel,
  benzylAssaySpecLabel,
  normalizeBenzylAssayNominal,
  BENZYL_ASSAY_NOMINAL_PCT,
  fillVolumePanelName,
  isFillVolumePanel,
} from './labCoaForm';
import { compressImageDataUrl } from './imageCompress';
import { fetchCoaImageRow } from './coaSelect';
import { resolvePanelPass } from './coaDisplayPanels';
import { formatLabelClaim } from './orderCatalog';
import {
  appendCoaUpdateLog,
  formatPostIssueUpdateNote,
  stripCoaSummaryBlobs,
  summarizeCoaContentChanges,
} from './coaUpdateLog';

export type FentanylDetectionMark = '' | 'none_detected' | 'detected';

export interface CoaPdfStats {
  /** Shown under Average Net Peptide Content (e.g. "12.4 mg"). */
  avg_net_peptide_content: string;
  /** Number for "Mean of _ vials tested". */
  mean_of_vials_tested: string;
  /** Optional Average Purity value (e.g. "99.1%"). */
  avg_purity?: string;
  /** Fentanyl Detection result on the certificate. */
  fentanyl_detection: FentanylDetectionMark;
  include_molecular_weight: boolean;
  molecular_weight: string;
  sterility_method: SterilityMethod;
  /** null = Pending. */
  sterility_pass: AssayPassState;
  /** YYYY-MM-DD when 14-day culture is pending. */
  sterility_projected_completion: string;
  /** YYYY-MM-DD when sterility Pass/Fail was entered. */
  sterility_result_at: string;
  endotoxin_eu_ml: string;
  /** null = Pending. */
  endotoxin_pass: AssayPassState;
  /** null = Pending. */
  heavy_metals_pass: AssayPassState;
  heavy_metals: Record<HeavyMetalName, string>;
}

function findMetalPanel(panels: PanelResult[], metal: HeavyMetalName): PanelResult | undefined {
  const stem = metal.replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase();
  return panels.find(p => {
    const name = p.panel_name.toLowerCase();
    return name === metal.toLowerCase() || name.includes(stem);
  });
}

export function readHeavyMetalsFromCoa(coa: COA): {
  heavy_metals_pass: AssayPassState;
  heavy_metals: Record<HeavyMetalName, string>;
} {
  const panels = Array.isArray(coa.panel_results) ? coa.panel_results : [];
  const summary = (coa.result_summary ?? {}) as Record<string, unknown>;
  const heavy_metals = heavyMetalsEmptyDefaults();
  let sawAny = false;
  let sawFilled = false;
  let sawFail = false;
  let sawPending = false;
  for (const metal of HEAVY_METAL_NAMES) {
    const panel = findMetalPanel(panels, metal);
    if (!panel) continue;
    sawAny = true;
    const result = (panel.result || '').trim();
    const pendingText = !result || /^pending\b/i.test(result);
    heavy_metals[metal] = pendingText ? '' : result;
    if (!pendingText) sawFilled = true;
    if (panel.pass === null || pendingText) {
      sawPending = true;
    } else if (panel.pass === false) {
      sawFail = true;
    }
  }
  if (!sawAny) {
    return {
      heavy_metals_pass: parseAssayPassState(summary.heavy_metals_pass, null),
      heavy_metals,
    };
  }
  if (sawFail) {
    return { heavy_metals_pass: false, heavy_metals };
  }
  if (!sawFilled || sawPending) {
    return { heavy_metals_pass: null, heavy_metals };
  }
  return {
    heavy_metals_pass: true,
    heavy_metals: {
      ...heavyMetalsPassDefaults(),
      ...Object.fromEntries(
        HEAVY_METAL_NAMES.map(m => [m, heavy_metals[m] || HEAVY_METAL_PASS_RESULT]),
      ) as Record<HeavyMetalName, string>,
    },
  };
}

function deriveFentanylFromPanels(coa: COA): FentanylDetectionMark {
  const panels = Array.isArray(coa.panel_results) ? coa.panel_results : [];
  const fen = panels.find(p => p.panel_name.toLowerCase().includes('fentanyl'));
  if (!fen) return '';
  const result = (fen.result || '').toLowerCase();
  if (/none|not\s*detect|nd\b|pass/.test(result) || fen.pass) return 'none_detected';
  if (/detect|fail|positive/.test(result) || !fen.pass) return 'detected';
  return '';
}

function findPanel(panels: PanelResult[], ...keywords: string[]): PanelResult | undefined {
  const lowered = keywords.map(k => k.toLowerCase());
  return panels.find(p => {
    const name = p.panel_name.toLowerCase();
    return lowered.some(k => name.includes(k));
  });
}

function parseSterilityMethod(raw: unknown, panel?: PanelResult): SterilityMethod {
  if (raw === 'pcr' || raw === 'culture_14_day') return raw;
  const blob = `${panel?.panel_name ?? ''} ${panel?.specification ?? ''} ${panel?.result ?? ''}`.toLowerCase();
  if (/14[- ]?day|culture|usp\s*<.?71/.test(blob)) return 'culture_14_day';
  return 'pcr';
}

function parseEndotoxinValue(raw: string): string {
  const m = raw.replace(/eu\/m[lg]/gi, '').replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? m[0] : raw.trim();
}

export function fentanylDetectionLabel(mark: FentanylDetectionMark): string {
  if (mark === 'none_detected') return 'Not Detected';
  if (mark === 'detected') return 'Detected';
  return '';
}

export function readCoaPdfStats(coa: COA): CoaPdfStats {
  const summary = (coa.result_summary ?? {}) as Record<string, unknown>;
  const panels = Array.isArray(coa.panel_results) ? coa.panel_results : [];
  const sterilityPanel = findPanel(panels, 'steril');
  const endotoxinPanel = findPanel(panels, 'endotoxin', 'lal');
  const mwPanel = findPanel(panels, 'molecular weight', 'molecular');

  const fromAssay = computeAssayAveragesFromPanels(panels, coa.purity_percent, summary);
  const content =
    (typeof summary.avg_net_peptide_content === 'string' && summary.avg_net_peptide_content.trim())
    || fromAssay.avg_net_peptide_content
    || '';
  const mean =
    (typeof summary.mean_of_vials_tested === 'string' && summary.mean_of_vials_tested.trim())
    || (typeof summary.vial_count === 'number' && String(summary.vial_count))
    || (typeof summary.vials_tested === 'string' && summary.vials_tested.trim())
    || fromAssay.mean_of_vials_tested
    || '';
  const purity =
    (typeof summary.avg_purity === 'string' && summary.avg_purity.trim())
    || fromAssay.avg_purity
    || (coa.purity_percent != null ? `${formatCoaDecimal(coa.purity_percent)}%` : '');

  const fenRaw = typeof summary.fentanyl_detection === 'string' ? summary.fentanyl_detection : '';
  const fentanyl_detection: FentanylDetectionMark =
    fenRaw === 'none_detected' || fenRaw === 'detected'
      ? fenRaw
      : deriveFentanylFromPanels(coa);

  const mwFromSummary =
    typeof summary.molecular_weight === 'string'
      ? summary.molecular_weight
      : typeof summary.molecular_weight === 'number'
        ? String(summary.molecular_weight)
        : '';
  const mwFromCoa = coa.molecular_weight != null ? String(coa.molecular_weight) : '';
  const molecular_weight =
    mwFromSummary ||
    (mwPanel?.result ?? '').replace(/\s*da\s*$/i, '').trim() ||
    mwFromCoa;

  const includeFromSummary =
    typeof summary.include_molecular_weight === 'boolean'
      ? summary.include_molecular_weight
      : undefined;
  const include_molecular_weight =
    includeFromSummary ?? (!!mwPanel || (coa.molecular_weight != null && !!molecular_weight));

  const sterility_method = parseSterilityMethod(summary.sterility_method, sterilityPanel);
  const sterility_pass: AssayPassState =
    typeof summary.sterility_pass === 'boolean' || summary.sterility_pass === null
      ? parseAssayPassState(summary.sterility_pass, null)
      : sterilityPanel
        ? resolvePanelPass(sterilityPanel)
        : null;
  const sterility_projected_completion =
    sterility_method === 'culture_14_day'
      ? parseSterilityProjectedCompletion(
        summary.sterility_projected_completion,
        sterilityPanel?.result,
      )
      : '';
  const sterility_result_at = sterility_pass === null
    ? ''
    : sterilityResultEnteredAtFromSummary(summary);

  const endotoxinFromSummary =
    typeof summary.endotoxin_eu_ml === 'string' ? summary.endotoxin_eu_ml : '';
  const endotoxin_eu_ml =
    endotoxinFromSummary ||
    parseEndotoxinValue(endotoxinPanel?.result ?? '');

  const endotoxin_pass: AssayPassState =
    typeof summary.endotoxin_pass === 'boolean' || summary.endotoxin_pass === null
      ? parseAssayPassState(summary.endotoxin_pass, null)
      : endotoxinPanel
        ? resolvePanelPass(endotoxinPanel)
        : null;

  const metals = readHeavyMetalsFromCoa(coa);

  return {
    avg_net_peptide_content: content,
    mean_of_vials_tested: mean,
    avg_purity: purity,
    fentanyl_detection,
    include_molecular_weight,
    molecular_weight,
    sterility_method,
    sterility_pass,
    sterility_projected_completion,
    sterility_result_at,
    endotoxin_eu_ml,
    endotoxin_pass,
    heavy_metals_pass: metals.heavy_metals_pass,
    heavy_metals: metals.heavy_metals,
  };
}

/** Prefer dedicated columns; fall back to result_summary until migration is applied. */
export function hydrateCoaImages(coa: COA): COA {
  const summary = (coa.result_summary ?? {}) as Record<string, unknown>;
  const vialFromSummary = typeof summary.vial_image === 'string' ? summary.vial_image : '';
  const chromFromSummary = typeof summary.chromatogram_image === 'string' ? summary.chromatogram_image : '';
  const hplcFromSummary = typeof summary.hplc_image === 'string' ? summary.hplc_image : '';
  const logoFromSummary = typeof summary.company_logo === 'string' ? summary.company_logo : '';
  return {
    ...coa,
    vial_image: coa.vial_image || vialFromSummary || '',
    chromatogram_image: coa.chromatogram_image || chromFromSummary || '',
    hplc_image: coa.hplc_image || hplcFromSummary || '',
    company_logo: coa.company_logo || logoFromSummary || '',
  };
}

/** Normalize any image src (data URL, http(s), or site path) into a JPEG data URL for storage. */
export async function resolveImageAsDataUrl(src: string): Promise<string> {
  const value = (src || '').trim();
  if (!value) return '';

  // Already a compact data URL — only re-encode when over the size cap.
  if (/^data:image\/(png|jpeg|jpg);base64,/i.test(value)) {
    return compressImageDataUrl(value);
  }

  try {
    let blob: Blob;
    if (value.startsWith('data:image/')) {
      const res = await fetch(value);
      blob = await res.blob();
    } else {
      const url = value.startsWith('/') ? `${window.location.origin}${value}` : value;
      const res = await fetch(url);
      if (!res.ok) return '';
      blob = await res.blob();
    }
    // Scale while decoding — never build a full-resolution PNG data URL first
    // (that freezes Issue COA on large logos / chromatographs).
    const bitmap = await createImageBitmap(blob);
    const maxEdge = 900;
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return '';
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const draft = canvas.toDataURL('image/jpeg', 0.85);
    return compressImageDataUrl(draft);
  } catch {
    return '';
  }
}

/** Mild contain-zoom for uploaded HPLC chromatograms (keeps chart axes visible). */
export const COA_CHROMATOGRAM_ZOOM = 1.08;

async function loadHtmlImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('image load failed'));
    el.src = dataUrl;
  });
}

/**
 * Crop near-white / empty margins so a vial photo shows just the vial
 * (Vanguard-style product shot), with a small padding margin.
 */
async function loadHtmlImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('image load failed'));
    el.src = dataUrl;
  });
}

export async function trimImageWhitespace(
  src: string,
  opts?: { threshold?: number; padRatio?: number },
): Promise<string> {
  const dataUrl = await resolveImageAsDataUrl(src);
  if (!dataUrl) return '';

  const threshold = opts?.threshold ?? 242;
  const padRatio = opts?.padRatio ?? 0.06;

  try {
    const img = await loadHtmlImage(dataUrl);

    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || img.width;
    canvas.height = img.naturalHeight || img.height;
    if (canvas.width < 8 || canvas.height < 8) return dataUrl;

    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.drawImage(img, 0, 0);
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);

    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const a = data[i + 3];
        if (a < 12) continue;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r >= threshold && g >= threshold && b >= threshold) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }

    if (maxX <= minX || maxY <= minY) return dataUrl;

    const pad = Math.round(Math.max(width, height) * padRatio);
    minX = Math.max(0, minX - pad);
    minY = Math.max(0, minY - pad);
    maxX = Math.min(width - 1, maxX + pad);
    maxY = Math.min(height - 1, maxY + pad);

    const tw = maxX - minX + 1;
    const th = maxY - minY + 1;
    // If trim barely changes anything, keep original.
    if (tw * th > width * height * 0.97) return dataUrl;

    const out = document.createElement('canvas');
    out.width = tw;
    out.height = th;
    const outCtx = out.getContext('2d');
    if (!outCtx) return dataUrl;
    outCtx.fillStyle = '#ffffff';
    outCtx.fillRect(0, 0, tw, th);
    outCtx.drawImage(canvas, minX, minY, tw, th, 0, 0, tw, th);
    return out.toDataURL('image/png');
  } catch {
    return dataUrl;
  }
}

/**
 * Crop studio whitespace, then zoom/center the vial into a portrait frame so it
 * fills the certificate (and preview) box instead of floating in empty space.
 */
/** Extra cover zoom for vial product shots on certificates. 1 = exact cover-fit. */
export const COA_VIAL_ZOOM = 1;

export async function prepareVialImage(src: string): Promise<string> {
  // Keep a bit more studio margin so the vial isn't cropped edge-to-edge.
  const trimmed = await trimImageWhitespace(src, { padRatio: 0.05, threshold: 248 });
  const dataUrl = trimmed || (await resolveImageAsDataUrl(src));
  if (!dataUrl) return '';

  try {
    const img = await loadHtmlImage(dataUrl);
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (iw < 8 || ih < 8) return dataUrl;

    // Portrait frame matching the COA vial column (~104×160).
    const outW = 520;
    const outH = 780;
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return dataUrl;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    // Cover-fit into the portrait frame (no extra zoom — show more of the vial).
    const scale = Math.max(outW / iw, outH / ih) * COA_VIAL_ZOOM;
    const dw = iw * scale;
    const dh = ih * scale;
    const dx = (outW - dw) / 2;
    const dy = (outH - dh) / 2;
    ctx.drawImage(img, dx, dy, dw, dh);
    return canvas.toDataURL('image/jpeg', 0.92);
  } catch {
    return dataUrl;
  }
}

export function isMissingCoaImageColumnError(message: string): boolean {
  return /vial_image|chromatogram_image|hplc_image|schema cache/i.test(message);
}

/** Strip image columns and stash them on result_summary for legacy schemas. */
export function payloadWithoutImageColumns(payload: Record<string, unknown>): Record<string, unknown> {
  const vial_image = typeof payload.vial_image === 'string' ? payload.vial_image : '';
  const chromatogram_image = typeof payload.chromatogram_image === 'string' ? payload.chromatogram_image : '';
  const hplc_image = typeof payload.hplc_image === 'string' ? payload.hplc_image : '';
  const { vial_image: _v, chromatogram_image: _c, hplc_image: _h, result_summary, ...rest } = payload;
  const summary =
    result_summary && typeof result_summary === 'object' && !Array.isArray(result_summary)
      ? (result_summary as Record<string, unknown>)
      : {};
  return {
    ...rest,
    result_summary: {
      ...summary,
      vial_image,
      chromatogram_image,
      hplc_image,
    },
  };
}

export type CoaPdfPrepPayload = {
  vial_image: string;
  chromatogram_image: string;
  /** Unique HPLC / chromatograph photo for this run. */
  hplc_image?: string;
  /** Measured HPLC points for the interactive digital chromatogram. */
  chromatogram_data?: COA['chromatogram_data'] | null;
  /** Brand logo for HPLC watermark; snapshotted onto coa.company_logo. */
  company_logo?: string;
  avg_net_peptide_content: string;
  mean_of_vials_tested: string;
  avg_purity?: string;
  /** Chemist can set/correct label claim if missing from the order. */
  labeled_content?: string;
  label_claim_unit?: string;
  /** When false, CAS Number is omitted from the digital certificate. */
  include_cas_number?: boolean;
  /** CAS registry number written to coa.peptide_sequence when included. */
  cas_number?: string;
  fentanyl_detection: FentanylDetectionMark;
  include_molecular_weight: boolean;
  molecular_weight: string;
  sterility_method: SterilityMethod;
  sterility_pass: AssayPassState;
  /** YYYY-MM-DD projected completion for pending 14-day culture. */
  sterility_projected_completion?: string;
  /** YYYY-MM-DD when sterility Pass/Fail was entered. */
  sterility_result_at?: string;
  endotoxin_eu_ml: string;
  endotoxin_pass: AssayPassState;
  heavy_metals_pass: AssayPassState;
  heavy_metals: Record<HeavyMetalName, string>;
  /** When false, strip/omit sterility from panel_results (ordered tests only). */
  include_sterility?: boolean;
  include_endotoxin?: boolean;
  include_heavy_metals?: boolean;
  include_ph?: boolean;
  ph_result?: string;
  include_benzyl_pq?: boolean;
  benzyl_assay_nominal?: number;
  benzyl_purity?: string;
  benzyl_quantity?: string;
  /** When false, the certificate omits the chromatogram image and trace. */
  include_chromatogram?: boolean;
  /** BAC water — overwrite measured Net Content panel result. */
  measured_net_content?: string;
};

function upsertNamedPanel(
  panels: PanelResult[],
  match: (name: string) => boolean,
  next: PanelResult | null,
): PanelResult[] {
  const idx = panels.findIndex(p => match(p.panel_name.toLowerCase()));
  if (!next) {
    if (idx < 0) return panels;
    return panels.filter((_, i) => i !== idx);
  }
  if (idx < 0) return [...panels, next];
  const copy = [...panels];
  copy[idx] = next;
  return copy;
}

/** Sync panel_results + molecular_weight from prep controls. */
export function applyPrepToCoaPanels(coa: COA, prep: CoaPdfPrepPayload): {
  panel_results: PanelResult[];
  molecular_weight: number | null;
} {
  let panels = Array.isArray(coa.panel_results) ? [...coa.panel_results] : [];

  const claimAmount = (prep.labeled_content || '').trim();
  if (claimAmount) {
    const claimLabel = formatLabelClaim(claimAmount, (prep.label_claim_unit || 'mg').trim() || 'mg');
    panels = panels.map(p => {
      const n = p.panel_name.toLowerCase();
      if (
        (n.includes('net content') || n.includes('peptide content') || /fill\s*volume/.test(n))
        && !n.startsWith('blend content')
      ) {
        return { ...p, specification: `Label claim: ${claimLabel}` };
      }
      return p;
    });
  }

  const measuredNet = (prep.measured_net_content || '').trim();
  if (measuredNet && (prep.include_benzyl_pq || panels.some(p => isFillVolumePanel(p.panel_name)))) {
    const claimUnit = (prep.label_claim_unit || 'mg').trim() || 'mg';
    const claimLabel = claimAmount
      ? formatLabelClaim(claimAmount, claimUnit)
      : '';
    panels = upsertNamedPanel(
      panels,
      name => isFillVolumePanel(name)
        || ((name.includes('net content') || name.includes('peptide content')) && !name.startsWith('blend content')),
      {
        panel_name: fillVolumePanelName(),
        specification: claimLabel ? `Label claim: ${claimLabel}` : 'Fill volume',
        result: measuredNet,
        pass: true,
      },
    );
  }

  panels = upsertNamedPanel(
    panels,
    name => name.includes('steril'),
    (() => {
      const hadSterility = panels.some(p => /steril/i.test(p.panel_name));
      const includeSterility = prep.include_sterility ?? hadSterility;
      if (!includeSterility) return null;
      const projected = prep.sterility_method === 'culture_14_day'
        ? (prep.sterility_projected_completion || '').trim()
        : '';
      if (prep.sterility_pass === null) {
        return {
          panel_name: sterilityPanelName(prep.sterility_method),
          specification: 'Not Detected',
          result: formatSterilityPendingResult(projected),
          pass: null,
        };
      }
      return {
        panel_name: sterilityPanelName(prep.sterility_method),
        specification: 'Not Detected',
        result: formatSterilityFinalResult(
          prep.sterility_pass,
          prep.sterility_method,
          prep.sterility_result_at,
        ),
        pass: prep.sterility_pass,
      };
    })(),
  );

  panels = upsertNamedPanel(
    panels,
    name => name.includes('endotoxin') || name.includes('lal'),
    (() => {
      const hadEndotoxin = panels.some(p => /endotoxin|lal/i.test(p.panel_name));
      const includeEndotoxin = prep.include_endotoxin ?? hadEndotoxin;
      if (!includeEndotoxin) return null;
      return prep.endotoxin_pass === null
        ? {
            panel_name: endotoxinPanelName(),
            specification: ENDOTOXIN_SPEC_EU_ML,
            result: 'Pending',
            pass: null,
          }
        : {
            panel_name: endotoxinPanelName(),
            specification: ENDOTOXIN_SPEC_EU_ML,
            result: formatEndotoxinResult(prep.endotoxin_eu_ml),
            pass: prep.endotoxin_pass,
          };
    })(),
  );

  panels = upsertNamedPanel(
    panels,
    name => isBenzylPqPanel(name),
    (() => {
      const hadBenzyl = panels.some(p => isBenzylPqPanel(p.panel_name));
      const includeBenzyl = prep.include_benzyl_pq ?? hadBenzyl;
      if (!includeBenzyl) return null;
      const purity = prep.benzyl_purity || '';
      const nominal = normalizeBenzylAssayNominal(
        prep.benzyl_assay_nominal ?? BENZYL_ASSAY_NOMINAL_PCT,
      );
      return {
        panel_name: benzylPqPanelName(),
        specification: benzylAssaySpecLabel(nominal),
        result: formatBenzylPqResult(purity),
        pass: benzylPqPassFromResult(purity, '', nominal),
      };
    })(),
  );

  panels = upsertNamedPanel(
    panels,
    name => isPhPanel(name),
    (() => {
      const hadPh = panels.some(p => isPhPanel(p.panel_name));
      const includePh = prep.include_ph ?? hadPh;
      if (!includePh) return null;
      const formatted = formatPhResult(prep.ph_result || '');
      const pass = phPassFromResult(formatted);
      return {
        panel_name: phPanelName(),
        specification: PH_SPEC_LABEL,
        result: pass === null ? '' : formatted,
        pass,
      };
    })(),
  );

  const mwTrim = prep.molecular_weight.trim();
  const mwNum = parseFloat(mwTrim);
  const includeMw = prep.include_molecular_weight && mwTrim.length > 0 && Number.isFinite(mwNum);

  panels = upsertNamedPanel(
    panels,
    name => name.includes('molecular'),
    includeMw
      ? {
          panel_name: 'Molecular Weight (Da)',
          specification: '+/- 2 Da',
          result: mwTrim,
          pass: true,
        }
      : null,
  );

  panels = upsertNamedPanel(
    panels,
    name => name.includes('fentanyl'),
    prep.fentanyl_detection === 'none_detected' || prep.fentanyl_detection === 'detected'
      ? {
          panel_name: 'Fentanyl Detection',
          specification: 'Not Detected',
          result: prep.fentanyl_detection === 'none_detected' ? 'Not Detected' : 'Detected',
          pass: prep.fentanyl_detection === 'none_detected',
        }
      : null,
  );

  const hadMetals = panels.some(p =>
    HEAVY_METAL_NAMES.some(m => p.panel_name.toLowerCase().includes(
      m.replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase(),
    )),
  );
  const includeHeavyMetals = prep.include_heavy_metals ?? hadMetals;
  for (const metal of HEAVY_METAL_NAMES) {
    panels = upsertNamedPanel(
      panels,
      name => name.includes(metal.replace(/\s*\(.*\)\s*$/, '').trim().toLowerCase())
        || name === metal.toLowerCase(),
      includeHeavyMetals
        ? (() => {
            const pending = prep.heavy_metals_pass === null;
            const result = pending
              ? 'Pending'
              : ((prep.heavy_metals[metal] ?? '').trim()
                || (prep.heavy_metals_pass ? HEAVY_METAL_PASS_RESULT : ''));
            return {
              panel_name: metal,
              specification: HEAVY_METAL_USP_SPECS[metal],
              result,
              pass: pending ? null : prep.heavy_metals_pass === true,
            };
          })()
        : null,
    );
  }

  return {
    panel_results: panels,
    molecular_weight: includeMw ? mwNum : null,
  };
}

/** Persist PDF images + Average Net Peptide Content stats for generation. */
export async function saveCoaPdfPrep(
  coa: COA,
  prep: CoaPdfPrepPayload,
): Promise<{ coa: COA; error: string | null }> {
  // Prefer images from prep, but never blank out vial / chromatogram / watermark already on the COA.
  // Workflow rows omit image columns, so reload them before deciding what to keep.
  const storedImages = await fetchCoaImageRow(coa.id);
  const hydrated = hydrateCoaImages({
    ...coa,
    vial_image: coa.vial_image || storedImages?.vial_image || '',
    chromatogram_image: coa.chromatogram_image || storedImages?.chromatogram_image || '',
    hplc_image: coa.hplc_image || storedImages?.hplc_image || '',
    company_logo: coa.company_logo || storedImages?.company_logo || '',
  });

  // Kanban / list rows omit result_summary — load it so Prepare doesn't wipe prior keys / update_log.
  let priorSummary: Record<string, unknown> =
    (coa.result_summary && typeof coa.result_summary === 'object')
      ? (coa.result_summary as Record<string, unknown>)
      : {};
  if (Object.keys(priorSummary).length === 0) {
    const { data: summaryRow } = await supabase
      .from('coas')
      .select('result_summary')
      .eq('id', coa.id)
      .maybeSingle();
    if (summaryRow?.result_summary && typeof summaryRow.result_summary === 'object') {
      priorSummary = summaryRow.result_summary as Record<string, unknown>;
    }
  }

  const sterilityResultAt = prep.include_sterility === false
    ? ''
    : resolveSterilityResultEnteredAt(priorSummary, prep.sterility_pass);
  const prepWithSterilityDate: CoaPdfPrepPayload = {
    ...prep,
    sterility_result_at: sterilityResultAt,
  };
  const { panel_results, molecular_weight } = applyPrepToCoaPanels(coa, prepWithSterilityDate);
  // Keep the photo already on the certificate when Prepare saves without a replacement.
  const prepVial = (prep.vial_image || '').trim() || (hydrated.vial_image || '');
  const prepHplc = (
    (prep.hplc_image !== undefined ? prep.hplc_image : '') || hydrated.hplc_image || ''
  ).trim();
  const prepWatermark = (prep.chromatogram_image || '').trim() || (hydrated.chromatogram_image || '');
  const prepLogo = (prep.company_logo || '').trim() || (hydrated.company_logo || '');
  const preparedVial = prepVial ? await prepareVialImage(prepVial) : '';
  const [vialCompressed, companyLogoCompressed, watermarkCompressed, hplcCompressed] = await Promise.all([
    compressImageDataUrl(preparedVial),
    compressImageDataUrl(prepLogo),
    compressImageDataUrl(prepWatermark),
    compressImageDataUrl(prepHplc),
  ]);
  // Compression can return '' on failure — fall back to the pre-compress src so attachments survive.
  const vialImage = vialCompressed || preparedVial || hydrated.vial_image || '';
  const companyLogo = companyLogoCompressed || prepLogo || hydrated.company_logo || '';

  const includeChromatogram = prep.include_chromatogram !== false && priorSummary.ph_only !== true;
  const watermark = includeChromatogram
    ? (watermarkCompressed || prepWatermark || hydrated.chromatogram_image || '')
    : '';
  const hplcImage = includeChromatogram
    ? (hplcCompressed || prepHplc || hydrated.hplc_image || '')
    : '';

  const baseSummary = {
    ...stripCoaSummaryBlobs(priorSummary),
    avg_net_peptide_content: prep.avg_net_peptide_content.trim(),
    mean_of_vials_tested: prep.mean_of_vials_tested.trim(),
    avg_purity: (prep.avg_purity ?? '').trim(),
    vials_tested: prep.mean_of_vials_tested.trim(),
    fentanyl_detection: prep.fentanyl_detection || '',
    include_molecular_weight: prep.include_molecular_weight,
    molecular_weight: prep.include_molecular_weight ? prep.molecular_weight.trim() : '',
    sterility_method: prep.sterility_method,
    sterility_pass: prep.sterility_pass,
    sterility_method_label: STERILITY_METHOD_LABELS[prep.sterility_method],
    sterility_specification: 'Not Detected',
    sterility_projected_completion:
      prep.sterility_method === 'culture_14_day' && prep.sterility_pass === null
        ? (prep.sterility_projected_completion || '').trim()
        : '',
    sterility_result_at: sterilityResultAt,
    endotoxin_eu_ml: prep.endotoxin_eu_ml.trim(),
    endotoxin_pass: prep.endotoxin_pass,
    ...(typeof prep.include_sterility === 'boolean' ? { include_sterility: prep.include_sterility } : {}),
    ...(typeof prep.include_endotoxin === 'boolean' ? { include_endotoxin: prep.include_endotoxin } : {}),
    ...(typeof prep.include_heavy_metals === 'boolean' ? { include_heavy_metals: prep.include_heavy_metals } : {}),
    ...(typeof prep.include_ph === 'boolean' ? { include_ph: prep.include_ph } : {}),
    include_chromatogram: priorSummary.ph_only === true
      ? false
      : (typeof prep.include_chromatogram === 'boolean'
        ? prep.include_chromatogram
        : priorSummary.include_chromatogram !== false),
    ...(typeof prep.ph_result === 'string' ? { ph_result: formatPhResult(prep.ph_result) } : {}),
    ...(typeof prep.include_benzyl_pq === 'boolean' ? { include_benzyl_pq: prep.include_benzyl_pq } : {}),
    ...(prep.benzyl_assay_nominal != null
      ? { benzyl_assay_nominal: normalizeBenzylAssayNominal(prep.benzyl_assay_nominal) }
      : {}),
    ...(typeof prep.benzyl_purity === 'string' ? { benzyl_purity: formatBenzylPurity(prep.benzyl_purity) } : {}),
    ...(typeof prep.benzyl_quantity === 'string' ? { benzyl_quantity: prep.benzyl_quantity.trim() } : {}),
    ...((prep.labeled_content || '').trim()
      ? {
          labeled_content: (prep.labeled_content || '').trim(),
          label_claim_unit: (prep.label_claim_unit || 'mg').trim() || 'mg',
        }
      : {}),
    include_cas_number: prep.include_cas_number !== false,
  };

  const includeCas = prep.include_cas_number !== false;
  const resolvedCas = includeCas
    ? (
      looksLikeCasNumber(prep.cas_number || '')
        ? (prep.cas_number || '').trim()
        : resolveCasNumber(
          prep.cas_number,
          coa.sample_name,
          coa.display_name,
          coa.peptide_sequence,
        )
    )
    : '';

  // Never embed base64 images in result_summary — that freezes COA pages (multi‑MB JSON).
  const summaryRecord = baseSummary as Record<string, unknown>;
  delete summaryRecord.vial_image;
  delete summaryRecord.chromatogram_image;
  delete summaryRecord.hplc_image;
  delete summaryRecord.company_logo;

  // Keep overall_result in sync when deferred assays finish (or stay pending).
  const pendingLeft = panel_results.some(p => resolvePanelPass(p) === null);
  const anyFail = panel_results.some(p => resolvePanelPass(p) === false);
  const overall_result: COA['overall_result'] = pendingLeft
    ? 'pending'
    : anyFail
      ? 'fail'
      : 'pass';

  const changeNote = summarizeCoaContentChanges(
    { panel_results: hydrated.panel_results, overall_result: hydrated.overall_result },
    { panel_results, overall_result },
  );
  // Always log post-issue edits (including Pending ↔ PASS/FAIL) so the certificate audit trail stays complete.
  const stage = coaWorkflowStage(hydrated);
  const previousVial = (hydrated.vial_image || '').trim();
  const incomingVial = (prep.vial_image || '').trim();
  const vialAdded = !!vialImage && !!incomingVial && incomingVial !== previousVial;
  // A new vial photo belongs in In testing. Do not leave it in Issued, and do not
  // pull a certificate that is already in review, verified, or published backward.
  const moveToTesting = vialAdded && (stage === 'issued' || stage === 'awaiting_info');
  const postIssue = !moveToTesting && (
    stage === 'issued'
    || stage === 'pending_review'
    || stage === 'verified'
    || stage === 'published'
    || hydrated.is_public
  );
  const result_summary = moveToTesting
    ? appendCoaUpdateLog(
      baseSummary,
      ['Vial photo added — moved to In testing', changeNote].filter(Boolean).join(' · '),
    )
    : postIssue
      ? appendCoaUpdateLog(
        baseSummary,
        formatPostIssueUpdateNote(hydrated, changeNote || 'Certificate details updated'),
      )
      : (changeNote ? appendCoaUpdateLog(baseSummary, changeNote) : baseSummary);

  const next: COA = {
    ...hydrated,
    ...(moveToTesting ? { coa_workflow_stage: 'testing_in_progress' as const, is_public: false } : {}),
    vial_image: vialImage,
    chromatogram_image: watermark,
    hplc_image: hplcImage,
    company_logo: companyLogo || hydrated.company_logo || '',
    result_summary,
    panel_results,
    molecular_weight,
    peptide_sequence: includeCas ? (resolvedCas || hydrated.peptide_sequence || '') : '',
    overall_result,
    ...(!includeChromatogram
      ? {
          chromatogram_data: {
            vial_size: (hydrated.chromatogram_data as { vial_size?: string } | null)?.vial_size,
          },
        }
      : prep.chromatogram_data
        ? { chromatogram_data: prep.chromatogram_data }
        : {}),
  };

  const direct = {
    ...(moveToTesting ? { coa_workflow_stage: 'testing_in_progress', is_public: false } : {}),
    vial_image: vialImage || '',
    chromatogram_image: watermark,
    hplc_image: hplcImage || '',
    company_logo: companyLogo || hydrated.company_logo || '',
    result_summary,
    panel_results,
    molecular_weight,
    peptide_sequence: includeCas ? (resolvedCas || '') : '',
    overall_result,
    ...(!includeChromatogram
      ? {
          chromatogram_data: {
            vial_size: (hydrated.chromatogram_data as { vial_size?: string } | null)?.vial_size,
          },
        }
      : prep.chromatogram_data
        ? { chromatogram_data: prep.chromatogram_data }
        : {}),
  };

  const { error } = await supabase.from('coas').update(direct).eq('id', coa.id);
  if (!error) return { coa: next, error: null };

  if (!isMissingCoaImageColumnError(error.message)) {
    return { coa: hydrated, error: error.message };
  }

  // Prefer keeping vial/watermark columns when only `hplc_image` is missing.
  if (/hplc_image/i.test(error.message || '')) {
    const { hplc_image: _h, ...restDirect } = direct;
    const summaryWithHplc = {
      ...result_summary,
      ...(hplcImage ? { hplc_image: hplcImage } : {}),
    };
    const retry = await supabase
      .from('coas')
      .update({ ...restDirect, result_summary: summaryWithHplc })
      .eq('id', coa.id);
    if (!retry.error) {
      return {
        coa: { ...next, hplc_image: hplcImage, result_summary: summaryWithHplc },
        error: null,
      };
    }
    if (!isMissingCoaImageColumnError(retry.error.message)) {
      return { coa: hydrated, error: retry.error.message };
    }
  }

  const fallbackPayload = payloadWithoutImageColumns({
    ...direct,
    result_summary: baseSummary,
  });
  const fallback = await supabase.from('coas').update(fallbackPayload).eq('id', coa.id);
  if (fallback.error) return { coa: hydrated, error: fallback.error.message };

  return { coa: next, error: null };
}

/** @deprecated use saveCoaPdfPrep */
export async function saveCoaPdfImages(
  coa: COA,
  images: { vial_image: string; chromatogram_image: string },
): Promise<{ coa: COA; error: string | null }> {
  const stats = readCoaPdfStats(coa);
  return saveCoaPdfPrep(coa, {
    ...images,
    avg_net_peptide_content: stats.avg_net_peptide_content,
    mean_of_vials_tested: stats.mean_of_vials_tested,
    avg_purity: stats.avg_purity,
    fentanyl_detection: stats.fentanyl_detection,
    include_molecular_weight: stats.include_molecular_weight,
    molecular_weight: stats.molecular_weight,
    sterility_method: stats.sterility_method,
    sterility_pass: stats.sterility_pass,
    sterility_projected_completion: stats.sterility_projected_completion,
    endotoxin_eu_ml: stats.endotoxin_eu_ml,
    endotoxin_pass: stats.endotoxin_pass,
    heavy_metals_pass: stats.heavy_metals_pass,
    heavy_metals: stats.heavy_metals,
  });
}

/** Header logo snapshotted on the COA (left of company name). Returns a displayable src (no canvas convert). */
export async function resolveCoaHeaderLogo(coa: COA): Promise<string> {
  const hydrated = hydrateCoaImages(coa);
  const summary = (hydrated.result_summary && typeof hydrated.result_summary === 'object'
    ? hydrated.result_summary
    : {}) as Record<string, unknown>;
  // When the chemist opted out, only show a snapshotted column/summary logo.
  const applyLogo = summary.apply_company_logo !== false;
  const candidates: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) candidates.push(value.trim());
  };

  push(hydrated.company_logo);
  push(summary.company_logo);

  if (applyLogo) {
    const companyName = (hydrated.company_name || '').trim().toLowerCase();
    // Brands are separate companies — never fall back to the account default
    // (e.g. Valor) or any other profile when this COA names a specific brand.
    if (companyName && hydrated.user_id) {
      const { data: companies } = await supabase
        .from('companies')
        .select('name, logo')
        .eq('user_id', hydrated.user_id);
      const named = Array.isArray(companies)
        ? companies.find(c => (c.name || '').trim().toLowerCase() === companyName && c.logo)
        : undefined;
      push(named?.logo);
    }
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    // Prefer the original src for web display — converting large logos to PNG data URLs
    // freezes / crashes the tab. PDF download now uses print of this page.
    if (
      candidate.startsWith('data:image/')
      || candidate.startsWith('http://')
      || candidate.startsWith('https://')
      || candidate.startsWith('blob:')
      || candidate.startsWith('/')
    ) {
      return candidate;
    }
  }
  // Last resort: unknown but non-empty src (e.g. storage key that <img> can still load).
  return candidates[0] || '';
}

/**
 * HPLC watermark from the client's COA profile (`chromatograph_background`),
 * snapshotted onto the COA as `chromatogram_image` when the chemist applies it.
 * Never borrows another brand's watermark (e.g. default Valor on an ANG COA).
 */
export async function resolveCoaWatermark(coa: COA): Promise<string> {
  const hydrated = hydrateCoaImages(coa);
  const summary = (hydrated.result_summary && typeof hydrated.result_summary === 'object'
    ? hydrated.result_summary
    : {}) as Record<string, unknown>;
  if (summary.apply_watermark === false) return '';

  const candidates: string[] = [];
  const push = (value: unknown) => {
    if (typeof value === 'string' && value.trim()) candidates.push(value.trim());
  };

  // Snapshotted watermark (chemist applied at issue time).
  push(hydrated.chromatogram_image);
  push(summary.chromatogram_image);

  const companyName = (hydrated.company_name || '').trim().toLowerCase();
  if (companyName && hydrated.user_id) {
    const { data: companies } = await supabase
      .from('companies')
      .select('name, chromatograph_background')
      .eq('user_id', hydrated.user_id);

    const named = Array.isArray(companies)
      ? companies.find(c => (c.name || '').trim().toLowerCase() === companyName && c.chromatograph_background)
      : undefined;
    push(named?.chromatograph_background);
  }

  const seen = new Set<string>();
  for (const candidate of candidates) {
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    if (candidate.startsWith('data:image/') || candidate.startsWith('http') || candidate.startsWith('/')) {
      return candidate;
    }
  }
  return '';
}

/** @deprecated use resolveCoaWatermark */
export async function resolveCoaLogoWatermark(coa: COA): Promise<string> {
  return resolveCoaWatermark(coa);
}

export { sterilitySpecLabel };
