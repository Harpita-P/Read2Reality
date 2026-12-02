import type { ReactNode } from 'react';

const base = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
const make = (d: ReactNode) => () => <svg {...base}>{d}</svg>;

export const CameraIcon = make(<><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></>);
export const UploadIcon = make(<><path d="M12 16V4" /><path d="M7 9l5-5 5 5" /><path d="M4 20h16" /></>);
export const TextIcon = make(<><path d="M5 6h14" /><path d="M5 11h14" /><path d="M5 16h9" /></>);
export const TrashIcon = make(<><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /></>);
export const UpIcon = make(<path d="M6 15l6-6 6 6" />);
export const DownIcon = make(<path d="M6 9l6 6 6-6" />);
export const PlusIcon = make(<><path d="M12 5v14" /><path d="M5 12h14" /></>);
export const PlayIcon = make(<path d="M7 5l12 7-12 7z" />);
export const StopIcon = make(<rect x="6" y="6" width="12" height="12" rx="2" />);
export const GripIcon = make(<><circle cx="9" cy="7" r="1" /><circle cx="15" cy="7" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="9" cy="17" r="1" /><circle cx="15" cy="17" r="1" /></>);
export const InfoIcon = make(<><circle cx="12" cy="12" r="9" /><path d="M12 11v5" /><path d="M12 8h.01" /></>);
export const AlertIcon = make(<><path d="M12 4l9 16H3z" /><path d="M12 10v4" /><path d="M12 17h.01" /></>);
export const CheckIcon = make(<path d="M5 12l5 5 9-10" />);
export const ResetIcon = make(<><path d="M4 12a8 8 0 1 0 3-6.2" /><path d="M4 4v5h5" /></>);
export const LockIcon = make(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>);
