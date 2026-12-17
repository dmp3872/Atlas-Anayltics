import { supabase } from './supabase';
import { COA, OrderSample, PanelResult } from './types';
import { generateOrderNumber } from './utils';
import { notifyOrderUpdate } from './notifications';
import { clientAllowsFreeRetest } from './clientPricing';

export { clientAllowsFreeRetest };

export function coaHasFailedResult(coa: Pick<COA, 'overall_result' | 'panel_results'>): boolean {
  if (coa.overall_result === 'fail') return true;
  const panels = (Array.isArray(coa.panel_results) ? coa.panel_results : []) as PanelResult[];
  return panels.some(panel => panel?.pass === false);
}

function retestMarker(sampleId: string | null | undefined, coaId: string): string {
  return `free_retest_of:${sampleId || coaId}`;
}

export async function createFreeRetestOrder(opts: {
  userId: string;
  coa: COA;
  sample?: OrderSample | null;
}): Promise<{ orderNumber: string; alreadyExisted: boolean }> {
  const marker = retestMarker(opts.coa.sample_id || opts.sample?.id, opts.coa.id);
  const { data: existing, error: existingErr } = await supabase
    .from('orders')
    .select('id, order_number, notes')
    .eq('user_id', opts.userId)
    .ilike('notes', `%${marker}%`)
    .limit(1);
  if (existingErr) throw existingErr;
  if (existing && existing.length > 0) {
    return { orderNumber: existing[0].order_number, alreadyExisted: true };
  }

  let sample = opts.sample ?? null;
  if (!sample && opts.coa.sample_id) {
    const { data } = await supabase
      .from('order_samples')
      .select('*')
      .eq('id', opts.coa.sample_id)
      .maybeSingle();
    sample = (data as OrderSample | null) ?? null;
  }

  const priorMeta = (sample?.metadata && typeof sample.metadata === 'object')
    ? { ...sample.metadata }
    : {};
  const failedPanels = ((Array.isArray(opts.coa.panel_results) ? opts.coa.panel_results : []) as PanelResult[])
    .filter(panel => panel?.pass === false)
    .map(panel => panel.panel_name);
  const metadata = {
    ...priorMeta,
    batch_number: (typeof priorMeta.batch_number === 'string' && priorMeta.batch_number)
      || opts.coa.batch_number
      || '',
    free_retest: true,
    retest_of_coa_id: opts.coa.id,
    retest_of_slug: opts.coa.slug,
    retest_of_sample_id: opts.coa.sample_id || sample?.id || null,
    failed_panels: failedPanels,
    line_total: 0,
    special_instructions: [
      typeof priorMeta.special_instructions === 'string' ? priorMeta.special_instructions : '',
      `Free retest of failed certificate ${opts.coa.slug}.`,
    ].filter(Boolean).join('\n'),
  };

  const orderNumber = generateOrderNumber();
  const note = {
    free_retest: true,
    [marker]: true,
    marker,
    source_coa_id: opts.coa.id,
    source_slug: opts.coa.slug,
    source_order_id: opts.coa.order_id || sample?.order_id || null,
    failed_panels: failedPanels,
    samples_detail: [metadata],
  };

  const sampleName = sample?.sample_name || opts.coa.sample_name || 'Retest';
  const displayName = sample?.display_name || opts.coa.display_name || sampleName;
  const orderPayload: Record<string, unknown> = {
    user_id: opts.userId,
    order_number: orderNumber,
    status: 'awaiting_sample',
    payment_status: 'waived',
    paid_at: new Date().toISOString(),
    payment_note: `Free retest of ${opts.coa.slug} — no charge`,
    rush_processing: false,
    lab_priority: 'normal',
    notes: `Free retest ${marker}\n${JSON.stringify(note)}`,
    subtotal: 0,
    discount_amount: 0,
    rush_fee: 0,
    total: 0,
    first_order_discount: false,
    company_name: opts.coa.company_name || '',
    prepaid_shipping: false,
  };

  const { data: order, error: orderError } = await supabase
    .from('orders')
    .insert(orderPayload)
    .select('id, order_number')
    .single();
  if (orderError) throw orderError;

  const { error: sampleError } = await supabase.from('order_samples').insert({
    order_id: order.id,
    user_id: opts.userId,
    sample_name: sampleName,
    display_name: displayName,
    sample_type: sample?.sample_type || 'single',
    vial_count: Math.max(1, Number(sample?.vial_count) || 1),
    panel_ids: sample?.panel_ids || [],
    status: 'awaiting_sample',
    metadata,
  });
  if (sampleError) throw sampleError;

  await notifyOrderUpdate(opts.userId, order.order_number, 'payment_waived');

  return { orderNumber: order.order_number, alreadyExisted: false };
}
