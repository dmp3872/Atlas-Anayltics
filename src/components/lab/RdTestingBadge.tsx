export default function RdTestingBadge({ className = '' }: { className?: string }) {
  return (
    <span className={`inline-flex items-center text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-violet-100 text-violet-900 border border-violet-200 ${className}`}>
      R&D
    </span>
  );
}
