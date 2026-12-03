export function NotebotLogo({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="nb-logo-svg"
    >
      <defs>
        <linearGradient id="nbLogoGrad" x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0A84FF" />
          <stop offset="100%" stopColor="#0D9488" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="16" fill="url(#nbLogoGrad)" />
      <rect x="20" y="14" width="26" height="32" rx="4" fill="rgba(255,255,255,0.28)" />
      <rect x="16" y="18" width="26" height="32" rx="4.5" fill="#FFFFFF" />
      <rect x="21" y="25" width="16" height="4" rx="2" fill="#FACC15" />
      <rect x="21" y="33" width="13" height="3" rx="1.5" fill="#CBD5E1" />
      <rect x="21" y="39" width="10" height="3" rx="1.5" fill="#CBD5E1" />
      <path d="M35 18H41V27L38 24.8L35 27V18Z" fill="#0A84FF" />
    </svg>
  );
}
