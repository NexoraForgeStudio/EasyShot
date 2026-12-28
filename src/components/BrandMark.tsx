export function BrandMark({ size = 20, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      {/* Four Precision Viewfinder Corner Brackets */}
      <path
        d="M 4 8.5 V 5.8 C 4 4.8 4.8 4 5.8 4 H 8.5 M 15.5 4 H 18.2 C 19.2 4 20 4.8 20 5.8 V 8.5 M 4 15.5 V 18.2 C 4 19.2 4.8 20 5.8 20 H 8.5 M 15.5 20 H 18.2 C 19.2 20 20 19.2 20 18.2 V 15.5"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Optical Shutter Aperture Ring */}
      <circle
        cx="12"
        cy="12"
        r="4.6"
        stroke="currentColor"
        strokeWidth="1.95"
      />
      {/* Central Shutter Iris Core */}
      <circle
        cx="12"
        cy="12"
        r="1.7"
        fill="currentColor"
      />
    </svg>
  );
}
