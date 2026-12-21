import type { LabTestService } from './orderCatalog.js';
import { RD_PQ_PANEL, RD_PQ_PRICE, RD_PQ_TEST_ID } from './orderCatalog.js';
import { ATLAS_SAFETY_PRO_PRICE } from './submissionUtils.js';

/** Hidden catalog row so bac-water lines can use an account rate without changing Atlas Pro. */
export const BAC_WATER_ACCOUNT_RATE_ID = 'bac_water_account_rate';

/** Bacteriostatic water testing price by login email. Atlas Pro stays on its own rate. */
const BAC_WATER_PRICE_BY_EMAIL: Record<string, number> = {
  'client@atlaslabs.test': 200,
};

/** Negotiated Atlas Safety Pro (Atlas Pro) package prices by login email. */
const ATLAS_PRO_PRICE_BY_EMAIL: Record<string, number> = {
  'client@atlaslabs.test': 500, // Valor Peptides
  'zackaryjonsmith@gmail.com': 500, // UMS Rx
  'sam@vista-rx.com': 500, // Samantha Verburg / ANG
};

/** Fallback match when email is unavailable but company is known. */
const ATLAS_PRO_PRICE_BY_COMPANY: Record<string, number> = {
  'ums rx': 500,
  'ums rx llc': 500,
  'valor peptides': 500,
  ang: 500,
};

export function bacWaterPriceForClient(opts?: {
  email?: string | null;
}): number | null {
  const email = (opts?.email || '').trim().toLowerCase();
  if (!email || BAC_WATER_PRICE_BY_EMAIL[email] == null) return null;
  return BAC_WATER_PRICE_BY_EMAIL[email]!;
}

/**
 * Logins whose profile name is Chris Client.
 * client@atlaslabs.test is the client login. admin@atlaslabs.test is the admin
 * login that uses the same Chris Client name.
 */
const CHRIS_CLIENT_EMAILS = new Set([
  'client@atlaslabs.test',
  'admin@atlaslabs.test',
]);

function isChrisClientEmail(email?: string | null): boolean {
  return CHRIS_CLIENT_EMAILS.has((email || '').trim().toLowerCase());
}

export function clientAllowsFreeRetest(email?: string | null): boolean {
  return isChrisClientEmail(email);
}

/** Manual wire checkout that records the order as paid. Chris Client only. */
export function clientAllowsManualWire(email?: string | null): boolean {
  return isChrisClientEmail(email);
}

/** $150 R&D purity and quantity option. client@atlaslabs only. */
export function clientAllowsRdTesting(email?: string | null): boolean {
  return (email || '').trim().toLowerCase() === 'client@atlaslabs.test';
}

export function atlasProPriceForClient(opts?: {
  email?: string | null;
  companyName?: string | null;
}): number {
  const email = (opts?.email || '').trim().toLowerCase();
  if (email && ATLAS_PRO_PRICE_BY_EMAIL[email] != null) {
    return ATLAS_PRO_PRICE_BY_EMAIL[email]!;
  }
  const company = (opts?.companyName || '').trim().toLowerCase();
  if (company && ATLAS_PRO_PRICE_BY_COMPANY[company] != null) {
    return ATLAS_PRO_PRICE_BY_COMPANY[company]!;
  }
  return ATLAS_SAFETY_PRO_PRICE;
}

/** Apply negotiated package prices onto the live order catalog. */
export function applyClientCatalogPricing(
  catalog: LabTestService[],
  opts?: { email?: string | null; companyName?: string | null },
): LabTestService[] {
  const atlasProPrice = atlasProPriceForClient(opts);
  const bacWaterPrice = bacWaterPriceForClient(opts);
  let next = catalog.filter(service =>
    service.id !== BAC_WATER_ACCOUNT_RATE_ID && service.id !== RD_PQ_TEST_ID,
  );
  if (atlasProPrice !== ATLAS_SAFETY_PRO_PRICE) {
    next = next.map(service =>
      service.id === 'atlas_pro' ? { ...service, price: atlasProPrice } : service,
    );
  }
  if (clientAllowsRdTesting(opts?.email)) {
    next = [
      ...next,
      {
        id: RD_PQ_TEST_ID,
        name: RD_PQ_PANEL.name,
        description: RD_PQ_PANEL.features.join(', '),
        price: RD_PQ_PRICE,
        turnaroundDays: 3,
        turnaroundLabel: '3 business days',
        vialsRequired: RD_PQ_PANEL.vialsRequired,
        available: true,
        canBePrimary: true,
        kind: 'package',
      },
    ];
  }
  if (bacWaterPrice != null) {
    next = [
      ...next,
      {
        id: BAC_WATER_ACCOUNT_RATE_ID,
        name: 'Bacteriostatic Water',
        description: 'Account rate for bacteriostatic water testing',
        price: bacWaterPrice,
        turnaroundDays: 5,
        turnaroundLabel: '3–5 business days',
        vialsRequired: 1,
        available: false,
        canBePrimary: false,
        kind: 'package',
      },
    ];
  }
  return next;
}
