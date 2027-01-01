/** Line icons for the admin menu: 20px grid, 1.5px stroke, currentColor. Drawn for this store. */

const PATHS = {
  home: <path d="M3.5 9 10 3.5 16.5 9v7a1 1 0 0 1-1 1H12v-5H8v5H4.5a1 1 0 0 1-1-1z" />,
  orders: (
    <>
      <path d="M3 11.5 5 4.5h10l2 7" />
      <path d="M3 11.5v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4h-4l-1 2H8l-1-2z" />
    </>
  ),
  prescription: (
    <>
      <path d="M6.5 4.5H5a1 1 0 0 0-1 1v10.5a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1V5.5a1 1 0 0 0-1-1h-1.5" />
      <rect x="7" y="3" width="6" height="3" rx="1" />
      <path d="M10 9.5v5M7.5 12h5" />
    </>
  ),
  products: (
    <>
      <path d="M3.5 4.5a1 1 0 0 1 1-1h5l7 7-6 6-7-7z" />
      <circle cx="7.25" cy="7.25" r="1.25" />
    </>
  ),
  customers: (
    <>
      <circle cx="10" cy="7" r="3" />
      <path d="M4 17c.8-3 3.2-4.5 6-4.5s5.2 1.5 6 4.5" />
    </>
  ),
  reminders: (
    <>
      <rect x="3.5" y="4.5" width="13" height="12" rx="1.5" />
      <path d="M3.5 8.5h13M7 3v3M13 3v3M7.5 12.5l1.8 1.8 3.2-3.5" />
    </>
  ),
  discounts: (
    <>
      <circle cx="10" cy="10" r="6.5" />
      <path d="M7.5 12.5l5-5" />
      <circle cx="7.75" cy="7.75" r=".9" />
      <circle cx="12.25" cy="12.25" r=".9" />
    </>
  ),
  areas: (
    <>
      <path d="M10 17s5.5-4.9 5.5-9a5.5 5.5 0 0 0-11 0c0 4.1 5.5 9 5.5 9z" />
      <circle cx="10" cy="8" r="1.9" />
    </>
  ),
  reports: (
    <>
      <rect x="4.5" y="10" width="2.75" height="6.5" rx="1" />
      <rect x="8.65" y="4" width="2.75" height="12.5" rx="1" />
      <rect x="12.8" y="7" width="2.75" height="9.5" rx="1" />
    </>
  ),
  inbox: <path d="M5.5 13.5A1.5 1.5 0 0 1 4 12V5.5A1.5 1.5 0 0 1 5.5 4h9A1.5 1.5 0 0 1 16 5.5V12a1.5 1.5 0 0 1-1.5 1.5H9.5L6 16.5v-3z" />,
  campaigns: (
    <>
      <path d="M3.5 8.5v3H6l6 3.5v-10L6 8.5z" />
      <path d="M6 11.5l1 4h2l-.8-3.2M14.5 8a2.5 2.5 0 0 1 0 4" />
    </>
  ),
  templates: <path d="M5.5 3.5h6l3 3v10h-9zM11.5 3.5v3h3M7.5 10h5M7.5 13h5" />,
  outbox: <path d="M16.5 3.5 3.5 8.5l5.5 2 2 5.5zM9 10.5l3-3" />,
  inventory: <path d="M3.5 6.5 10 3.5l6.5 3v7l-6.5 3-6.5-3zM3.5 6.5 10 9.5l6.5-3M10 9.5v7" />,
  categories: (
    <>
      <rect x="3.5" y="3.5" width="5" height="5" rx="1" />
      <rect x="11.5" y="3.5" width="5" height="5" rx="1" />
      <rect x="3.5" y="11.5" width="5" height="5" rx="1" />
      <rect x="11.5" y="11.5" width="5" height="5" rx="1" />
    </>
  ),
  delivery: (
    <>
      <path d="M2.5 5.5h9v8M11.5 8.5h3.2l2.8 3v2.5h-1.5M7.5 14h4.5M2.5 13.5V14H4.5" />
      <circle cx="6" cy="14.5" r="1.5" />
      <circle cx="14" cy="14.5" r="1.5" />
    </>
  ),
  importExport: <path d="M7 16V4M4 7l3-3 3 3M13 4v12M10 13l3 3 3-3" />,
  approvals: <path d="M10 3 4 5.5V10c0 3.5 2.6 6 6 7 3.4-1 6-3.5 6-7V5.5zM7.5 10l1.8 1.8 3.5-3.5" />,
  ai: <path d="M10 3.5l1.6 4.9 4.9 1.6-4.9 1.6-1.6 4.9-1.6-4.9L3.5 10l4.9-1.6z" />,
  users: (
    <>
      <circle cx="7.5" cy="7.5" r="2.5" />
      <path d="M3 16c.5-2.5 2.3-4 4.5-4s4 1.5 4.5 4" />
      <circle cx="13.5" cy="7" r="2" />
      <path d="M13.5 11.5c1.8 0 3.2 1.2 3.7 3.5" />
    </>
  ),
  audit: (
    <>
      <path d="M3.5 5.5h9M3.5 9.5h5M3.5 13.5h4" />
      <circle cx="14" cy="13" r="3" />
      <path d="M14 11.6V13l1 .9" />
    </>
  ),
  settings: (
    <>
      <path d="M15.75 8.67L17.53 8.94L17.53 11.06L15.75 11.33L15 13.13L16.07 14.57L14.57 16.07L13.13 15L11.33 15.75L11.06 17.53L8.94 17.53L8.67 15.75L6.87 15L5.43 16.07L3.93 14.57L5 13.13L4.25 11.33L2.47 11.06L2.47 8.94L4.25 8.67L5 6.87L3.93 5.43L5.43 3.93L6.87 5L8.67 4.25L8.94 2.47L11.06 2.47L11.33 4.25L13.13 5L14.57 3.93L16.07 5.43L15 6.87Z" />
      <circle cx="10" cy="10" r="2.5" />
    </>
  ),
  bell: <path d="M5.5 8a4.5 4.5 0 0 1 9 0v3.5l1.5 2.5H4l1.5-2.5zM8.25 16.5a1.9 1.9 0 0 0 3.5 0" />,
  chevron: <path d="M8 5.5l4.5 4.5L8 14.5" />,
  filter: <path d="M3.5 4.5h13l-5 6.25v4.75l-3 1.5v-6.25z" />,
  menu: <path d="M3.5 6h13M3.5 10h13M3.5 14h13" />,
  close: <path d="M5 5l10 10M15 5 5 15" />,
  external: <path d="M11.5 3.5h5v5M16.5 3.5l-7 7M14 11.5v4a1 1 0 0 1-1 1H4.5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h4" />,
  signOut: <path d="M8 3.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1H8M12.5 6.5 16 10l-3.5 3.5M16 10H7.5" />,
  lock: <path d="M5.5 9h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1ZM7 9V6.5a3 3 0 0 1 6 0V9M10 12v2" />,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className}>
      {PATHS[name]}
    </svg>
  );
}
