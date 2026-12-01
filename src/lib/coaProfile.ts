import { supabase } from './supabase';
import { Company } from './types';
import { POST_ISSUE_BRAND_FEE } from './orderCatalog';

export interface CoaProfileInput {
  name: string;
  website?: string;
  email?: string;
  address?: string;
  logo?: string;
  chromatograph_background?: string;
}

export function normalizeCoaProfileInput(input: CoaProfileInput): CoaProfileInput {
  return {
    name: input.name.trim(),
    website: (input.website ?? '').trim(),
    email: (input.email ?? '').trim(),
    address: (input.address ?? '').trim(),
    logo: input.logo ?? '',
    chromatograph_background: input.chromatograph_background ?? '',
  };
}

export async function fetchUserCompanies(userId: string): Promise<Company[]> {
  const { data, error } = await supabase
    .from('companies')
    .select('*')
    .eq('user_id', userId)
    .order('is_default', { ascending: false })
    .order('created_at', { ascending: true });
  if (error) throw error;
  return data ?? [];
}

/** Keep user_profiles.company_name / company_logo aligned with the default COA profile. */
export async function syncDefaultCompanyToProfile(userId: string) {
  const { data } = await supabase
    .from('companies')
    .select('name, logo')
    .eq('user_id', userId)
    .eq('is_default', true)
    .maybeSingle();
  await supabase
    .from('user_profiles')
    .update({ company_name: data?.name ?? '', company_logo: data?.logo ?? '' })
    .eq('id', userId);
}

export async function saveCoaProfile(
  userId: string,
  raw: CoaProfileInput,
  options: { editingId?: string; existingCount?: number; setAsDefault?: boolean } = {},
): Promise<{ company: Company | null; error: Error | null }> {
  const input = normalizeCoaProfileInput(raw);
  if (!input.name) {
    return { company: null, error: new Error('Company name is required.') };
  }

  const payload = {
    name: input.name,
    website: input.website,
    email: input.email,
    address: input.address,
    logo: input.logo,
    chromatograph_background: input.chromatograph_background,
  };

  if (options.editingId) {
    const { data, error } = await supabase
      .from('companies')
      .update(payload)
      .eq('id', options.editingId)
      .select()
      .single();
    if (error) return { company: null, error: new Error(error.message) };
    if (options.setAsDefault) {
      await supabase.from('companies').update({ is_default: false }).eq('user_id', userId);
      await supabase.from('companies').update({ is_default: true }).eq('id', options.editingId);
    }
    await syncDefaultCompanyToProfile(userId);
    return { company: data, error: null };
  }

  const isFirst = (options.existingCount ?? 0) === 0;
  const { data, error } = await supabase
    .from('companies')
    .insert({
      ...payload,
      user_id: userId,
      is_default: isFirst || options.setAsDefault,
    })
    .select()
    .single();

  if (error) return { company: null, error: new Error(error.message) };

  if (options.setAsDefault && !isFirst) {
    await supabase.from('companies').update({ is_default: false }).eq('user_id', userId);
    await supabase.from('companies').update({ is_default: true }).eq('id', data.id);
  }

  await syncDefaultCompanyToProfile(userId);
  return { company: data, error: null };
}

export function defaultCompany(companies: Company[]): Company | undefined {
  return companies.find(c => c.is_default) ?? companies[0];
}

export function coaAllowsBrandedCopy(coa: {
  coa_workflow_stage?: string | null;
  issued_at?: string | null;
}): boolean {
  const stage = coa.coa_workflow_stage || '';
  if (['issued', 'pending_review', 'verified', 'published'].includes(stage)) return true;
  return Boolean(coa.issued_at);
}

export type BrandedCoaPaymentMethod = 'card' | 'prepaid' | 'free';

export interface BrandedCoaCloneResult {
  id: string;
  slug: string;
  company_name: string;
  fee: number;
}

/** Brand names (lowercase) that already have a COA for the same sample as sourceCoaId. */
export async function fetchIssuedBrandNamesForSourceCoa(
  sourceCoaId: string,
): Promise<{ names: Set<string>; byName: Map<string, { id: string; slug: string }> }> {
  const names = new Set<string>();
  const byName = new Map<string, { id: string; slug: string }>();
  const { data: src, error: srcErr } = await supabase
    .from('coas')
    .select('id, sample_id, sample_name, batch_number, user_id')
    .eq('id', sourceCoaId)
    .maybeSingle();
  if (srcErr || !src) return { names, byName };

  let q = supabase
    .from('coas')
    .select('id, slug, company_name')
    .eq('user_id', src.user_id)
    .neq('id', sourceCoaId);
  if (src.sample_id) {
    q = q.eq('sample_id', src.sample_id);
  } else {
    q = q.eq('sample_name', src.sample_name).eq('batch_number', src.batch_number);
  }
  const { data } = await q;
  for (const row of data || []) {
    const key = String(row.company_name || '').trim().toLowerCase();
    if (!key) continue;
    names.add(key);
    byName.set(key, { id: String(row.id), slug: String(row.slug || '') });
  }
  return { names, byName };
}

function isLiveAtlasHost(): boolean {
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname.toLowerCase();
  return host === 'atlasanalyticlab.com' || host.endsWith('.atlasanalyticlab.com');
}

/** Clone an issued COA onto another of the owner's COA profiles (fee: POST_ISSUE_BRAND_FEE). */
export async function purchaseBrandedCoaCopy(opts: {
  sourceCoaId: string;
  companyId: string;
  paymentMethod: BrandedCoaPaymentMethod;
  paymentIntentId?: string;
}): Promise<BrandedCoaCloneResult> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) throw new Error('Sign in to purchase an additional COA.');

  // Card payments are only verified by the API; the RPC must never issue a card-paid copy.
  const cardPayment = opts.paymentMethod === 'card';
  const cardUnavailable = 'Card checkout is unavailable right now. Please try again later.';
  const live = isLiveAtlasHost();
  let apiReached = false;

  // Prefer the Vercel API (service-role clone). It skips the old DB 5-brand cap.
  // On the live site, never fall through to the capped RPC.
  try {
    const res = await fetch('/api/clone-coa-for-brand', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sourceCoaId: opts.sourceCoaId,
        companyId: opts.companyId,
        paymentMethod: opts.paymentMethod,
        ...(opts.paymentIntentId ? { paymentIntentId: opts.paymentIntentId } : {}),
      }),
    });
    const contentType = res.headers.get('content-type') || '';
    const isJson = contentType.includes('application/json');
    if (!isJson) {
      if (cardPayment || live) {
        throw new Error(cardPayment ? cardUnavailable : 'Additional COA checkout API did not respond. Hard-refresh and try again.');
      }
      if (res.status === 404 || res.status === 200) {
        // Local Vite serves SPA HTML for unknown /api — fall through to RPC.
      } else {
        throw new Error('Could not create the branded COA. Please try again.');
      }
    } else {
      apiReached = true;
      const payload = await res.json().catch(() => ({})) as Record<string, unknown>;
      const apiError = typeof payload.error === 'string' ? payload.error.trim() : '';
      if (!res.ok) {
        if (!live && !cardPayment && /not configured|missing Supabase keys/i.test(apiError)) {
          // Fall through to RPC for local/dev prepaid/free only.
        } else {
          throw new Error(apiError || 'Could not create the branded COA.');
        }
      } else {
        const slug = typeof payload.slug === 'string' ? payload.slug : '';
        if (!slug) throw new Error('Could not create the branded COA.');
        return {
          id: String(payload.id ?? ''),
          slug,
          company_name: typeof payload.company_name === 'string' ? payload.company_name : '',
          fee: typeof payload.fee === 'number' ? payload.fee : POST_ISSUE_BRAND_FEE,
        };
      }
    }
  } catch (err) {
    if (live || apiReached) throw err;
    const networkError = err instanceof TypeError
      || (err instanceof Error && /Failed to fetch|NetworkError|Load failed/i.test(err.message));
    if (!networkError) throw err;
    if (cardPayment) throw new Error(cardUnavailable);
  }
  if (cardPayment || live) {
    throw new Error(
      cardPayment
        ? cardUnavailable
        : 'Additional COA checkout is temporarily unavailable. Hard-refresh atlasanalyticlab.com and try again.',
    );
  }

  // Local/dev only — DB RPC still has a legacy 5-brand cap until the migration is applied.
  const { data, error } = await supabase.rpc('clone_coa_for_brand', {
    p_source_coa_id: opts.sourceCoaId,
    p_company_id: opts.companyId,
    p_payment_method: opts.paymentMethod,
  });
  if (error) {
    const missing = /could not find the function|schema cache/i.test(error.message);
    const capped = /maximum number of branded/i.test(error.message);
    const already = /already exists for this sample/i.test(error.message);
    throw new Error(
      missing
        ? 'Additional COA checkout is not available in this environment yet. Use the live site, or ask Atlas to enable it.'
        : capped
          ? 'This local database still has the old 5-brand COA cap. Use atlasanalyticlab.com (uncapped API) instead.'
          : already
            ? 'That brand already has a COA for this sample. Pick a different brand, or open the existing certificate from your portal.'
            : error.message,
    );
  }
  const row = (data ?? {}) as Record<string, unknown>;
  const slug = typeof row.slug === 'string' ? row.slug : '';
  if (!slug) throw new Error('Could not create the branded COA.');
  return {
    id: String(row.id ?? ''),
    slug,
    company_name: typeof row.company_name === 'string' ? row.company_name : '',
    fee: typeof row.fee === 'number' ? row.fee : POST_ISSUE_BRAND_FEE,
  };
}
