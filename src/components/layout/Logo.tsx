export function Logo({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <div
        className={`flex items-center justify-center rounded-xl bg-gradient-to-br from-blue-600 to-sky-500 text-white shadow-sm ${className}`}
      >
        <svg viewBox="0 0 24 24" fill="none" className="h-5 w-5" aria-hidden="true">
          <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.35" strokeWidth="1.75" />
          <circle cx="12" cy="12" r="5.25" stroke="currentColor" strokeOpacity="0.65" strokeWidth="1.75" />
          <path
            d="M12 7.5V16.5M12 7.5L9 10.5M12 7.5L15 10.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      <div className="leading-tight">
        <span className="block text-sm font-bold tracking-tight text-slate-900 dark:text-zinc-100">
          LocalShare
        </span>
        <span className="block text-[10px] font-medium text-slate-500 dark:text-zinc-400">
          Private LAN Transfer
        </span>
      </div>
    </div>
  );
}
