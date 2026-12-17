import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import { COA, OrderSample } from '../../lib/types';
import { clientAllowsFreeRetest, coaHasFailedResult, createFreeRetestOrder } from '../../lib/freeRetest';

interface Props {
  email?: string | null;
  userId: string;
  coa: COA;
  sample?: OrderSample | null;
  className?: string;
}

export default function FreeRetestButton({
  email,
  userId,
  coa,
  sample,
  className = '',
}: Props) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  if (!clientAllowsFreeRetest(email) || !coaHasFailedResult(coa)) return null;

  async function requestRetest() {
    if (busy) return;
    const label = coa.display_name || coa.sample_name || 'this sample';
    const ok = window.confirm(
      `Request a free retest of ${label}? This creates a $0 order for the failed item.`,
    );
    if (!ok) return;
    setBusy(true);
    try {
      const result = await createFreeRetestOrder({ userId, coa, sample });
      window.alert(
        result.alreadyExisted
          ? `A free retest is already open: ${result.orderNumber}`
          : `Free retest order ${result.orderNumber} is ready. Ship the replacement sample when you can.`,
      );
      navigate('/dashboard?tab=orders');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : 'Could not create the free retest order.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void requestRetest()}
      disabled={busy}
      className={`btn-ghost text-[11px] py-1 px-2 gap-1 inline-flex text-amber-800 disabled:opacity-50 ${className}`}
    >
      <RefreshCw size={11} className={busy ? 'animate-spin' : ''} />
      {busy ? 'Requesting…' : 'Free retest'}
    </button>
  );
}
