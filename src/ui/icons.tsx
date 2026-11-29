import type { SVGProps } from 'react';

const base = (props: SVGProps<SVGSVGElement>) => ({
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  ...props,
});

export function CheckIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M2.8 8.6 6.2 12l7-7.4" />
    </svg>
  );
}

export function MinusIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M3 8h10" />
    </svg>
  );
}

export function PlusIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

export function ChevronIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="m5 3 5 5-5 5" />
    </svg>
  );
}

export function SearchIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3 3" />
    </svg>
  );
}

export function UndoIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M3.2 6.5h6.2a3.3 3.3 0 0 1 0 6.6H6" />
      <path d="M5.6 3.6 3 6.5l2.6 2.6" />
    </svg>
  );
}

export function SaveIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M3 2.5h7.2L13.5 6v7.5H3z" />
      <path d="M5.4 2.5v3.4h4.6V2.5M5 13.5V9.6h6v3.9" />
    </svg>
  );
}

export function FolderIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M2.5 4.2h4l1.4 1.6h5.6v6.4h-11z" />
    </svg>
  );
}

export function DownloadIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M8 2.5v7.2M5.2 7l2.8 2.8L10.8 7" />
      <path d="M3 12.5v1.3h10v-1.3" />
    </svg>
  );
}

export function LinkIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M6.2 9.8a2.6 2.6 0 0 1 0-3.7l1.9-1.9a2.6 2.6 0 0 1 3.7 3.7l-.9.9" />
      <path d="M9.8 6.2a2.6 2.6 0 0 1 0 3.7l-1.9 1.9a2.6 2.6 0 0 1-3.7-3.7l.9-.9" />
    </svg>
  );
}

export function XIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="m4 4 8 8M12 4l-8 8" />
    </svg>
  );
}

export function SparkIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M8 2.2 9.3 6l3.8 1.4-3.8 1.4L8 12.6l-1.3-3.8L3 7.4 6.7 6z" />
      <path d="M12.6 11.2 13 12.6l1.4.4-1.4.4-.4 1.4-.4-1.4-1.4-.4 1.4-.4z" />
    </svg>
  );
}

export function CompareIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M2.6 3.5h4.2v9H2.6zM9.2 3.5h4.2v9H9.2zM6.8 8h2.4" />
    </svg>
  );
}

export function ExcludeIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <circle cx="8" cy="8" r="5.2" />
      <path d="M4.4 11.6 11.6 4.4" />
    </svg>
  );
}

export function RestoreIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.9" />
      <path d="M2.4 2.6V6h3.4" />
    </svg>
  );
}

export function HelpIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <circle cx="8" cy="8" r="5.4" />
      <path d="M6.2 5.9a1.85 1.85 0 0 1 3.6.6c0 1.2-1.8 1.4-1.8 2.6" />
      <circle cx="8" cy="11.4" r="0.4" />
    </svg>
  );
}

export function BookIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...base(props)}>
      <path d="M2.6 3.2h4.1a2 2 0 0 1 2 2v8.1a1.6 1.6 0 0 0-1.6-1.6H2.6z" />
      <path d="M13.4 3.2h-4.1a2 2 0 0 0-2 2v8.1a1.6 1.6 0 0 1 1.6-1.6h4.5z" />
    </svg>
  );
}
