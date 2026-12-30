import { Check } from 'lucide-react';
import {
  ATLAS_PRO_INCLUDED_CONFORMITY_VIALS,
  CONFORMITY_PRICE,
  FENTANYL_OPTION_LABEL,
  LabTestService,
  WizardSample,
  applyPrimaryTest,
  findTestService,
  formatSampleTests,
  isPackageMode,
  isRdPqSelection,
  sampleVialCount,
  toggleAlaCarteAssay,
} from '../../../lib/orderCatalog';
import { formatCurrency } from '../../../lib/utils';

interface Props {
  sample: WizardSample;
  catalog: LabTestService[];
  onChange: (next: WizardSample) => void;
}

export default function SampleTestingPicker({ sample, catalog, onChange }: Props) {
  const packages = catalog.filter(test => test.kind === 'package' && test.available);
  const assays = catalog.filter(test => test.kind !== 'package' && test.canBePrimary && test.available);
  const onPackage = isPackageMode(sample.test_mode) || isRdPqSelection(sample);

  return (
    <div className="rounded-xl border border-atlas-border bg-neutral-50/80 p-3 space-y-3">
      <div>
        <p className="text-sm font-semibold text-black">Testing for this sample</p>
        <p className="text-xs text-neutral-500 mt-0.5">
          {formatSampleTests(sample, catalog)} · {sampleVialCount(sample, catalog)} vial{sampleVialCount(sample, catalog) === 1 ? '' : 's'}
        </p>
      </div>

      <div className="grid sm:grid-cols-2 gap-2">
        {packages.map(test => {
          const selected = sample.primary_test_id === test.id;
          return (
            <button
              key={test.id}
              type="button"
              onClick={() => onChange({
                ...applyPrimaryTest(sample, test.id),
                conformity_extra: test.id === 'atlas_pro' ? sample.conformity_extra : 0,
                include_fentanyl: test.id === 'atlas_pro' ? sample.include_fentanyl : false,
              })}
              className={`text-left rounded-lg border px-3 py-2.5 transition-colors ${
                selected
                  ? 'border-brand-500 bg-white ring-1 ring-brand-300'
                  : 'border-atlas-border bg-white hover:border-brand-300'
              }`}
              aria-pressed={selected}
            >
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold text-black">{test.name}</p>
                {selected && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-brand-900 bg-brand-100 px-1.5 py-0.5 rounded">
                    <Check size={10} />
                    Selected
                  </span>
                )}
              </div>
              <p className="text-xs font-semibold text-brand-800 mt-1">{formatCurrency(test.price)}</p>
            </button>
          );
        })}
      </div>

      {sample.test_mode === 'atlas_pro' && (
        <div className="space-y-2">
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 rounded border-atlas-border"
              checked={sample.include_fentanyl}
              onChange={e => onChange({ ...sample, include_fentanyl: e.target.checked })}
            />
            <span>
              Include {FENTANYL_OPTION_LABEL}
              <span className="block text-xs text-neutral-500">
                Optional add-on · {formatCurrency(findTestService('fentanyl_detection', catalog)?.price ?? 59)}
              </span>
            </span>
          </label>
          <div className="flex items-center justify-between gap-3 text-sm">
            <span className="text-neutral-700">
              Extra conformity vials beyond {ATLAS_PRO_INCLUDED_CONFORMITY_VIALS} · {formatCurrency(CONFORMITY_PRICE)} each
            </span>
            <div className="flex items-center overflow-hidden rounded-lg border border-atlas-border bg-white">
              <button
                type="button"
                onClick={() => onChange({ ...sample, conformity_extra: Math.max(0, sample.conformity_extra - 1) })}
                disabled={sample.conformity_extra === 0}
                className="px-2 py-1 text-neutral-600 disabled:opacity-30"
                aria-label="Remove one extra conformity vial"
              >
                −
              </button>
              <span className="min-w-8 text-center text-sm font-bold">{sample.conformity_extra}</span>
              <button
                type="button"
                onClick={() => onChange({ ...sample, conformity_extra: sample.conformity_extra + 1 })}
                className="px-2 py-1 text-neutral-600"
                aria-label="Add one extra conformity vial"
              >
                +
              </button>
            </div>
          </div>
        </div>
      )}

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mb-2">Or build à la carte</p>
        <div className="grid sm:grid-cols-2 gap-1.5">
          {assays.map(test => {
            const isPrimary = !onPackage && sample.primary_test_id === test.id;
            const isAddon = !onPackage && sample.individual_tests.includes(test.id);
            const selected = isPrimary || isAddon;
            return (
              <button
                key={test.id}
                type="button"
                onClick={() => onChange(toggleAlaCarteAssay(sample, test.id))}
                className={`text-left rounded-lg border px-2.5 py-2 text-sm ${
                  selected
                    ? 'border-brand-500 bg-white ring-1 ring-brand-300'
                    : 'border-atlas-border bg-white hover:border-brand-300'
                }`}
                aria-pressed={selected}
              >
                <span className="font-medium text-black">{test.name}</span>
                <span className="block text-[11px] text-neutral-500">{formatCurrency(test.price)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
