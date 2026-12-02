import { useId, type ButtonHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { AlertIcon, CheckIcon, InfoIcon } from './icons';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({ variant = 'primary', small, icon, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; small?: boolean; icon?: boolean }) {
  return <button type="button" {...rest} className={`btn btn-${variant}${small ? ' btn-small' : ''}${icon ? ' btn-icon' : ''} ${className}`} />;
}

export function Card({ tone, className = '', children, ...rest }: { tone?: 'soft' | 'gold'; className?: string; children: ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={`card${tone ? ` ${tone}` : ''} ${className}`}>{children}</div>;
}

export function Toggle({ checked, onChange, title, description, disabled }: { checked: boolean; onChange: (v: boolean) => void; title: string; description?: ReactNode; disabled?: boolean }) {
  const id = useId();
  return (
    <label className="toggle" htmlFor={id}>
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-describedby={description ? `${id}-d` : undefined} />
      <span className="track" aria-hidden="true" />
      <span>
        <span className="t-title">{title}</span>
        {description && <span className="t-desc" id={`${id}-d`} style={{ display: 'block' }}>{description}</span>}
      </span>
    </label>
  );
}

export function Chip({ tone, children }: { tone?: 'teal' | 'gold' | 'danger'; children: ReactNode }) {
  return <span className={`chip${tone ? ` ${tone}` : ''}`}>{children}</span>;
}

export function Banner({ tone = 'info', title, children, action }: { tone?: 'info' | 'warn' | 'error' | 'success' | 'dev'; title?: string; children?: ReactNode; action?: ReactNode }) {
  const Icon = tone === 'error' || tone === 'warn' ? AlertIcon : tone === 'success' ? CheckIcon : InfoIcon;
  return (
    <div className={`banner ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon />
      <div className="b-body">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action}
    </div>
  );
}

export function Spinner({ label = 'Working' }: { label?: string }) {
  return <span className="spinner" role="progressbar" aria-label={label} />;
}

export function TextArea({ label, hint, className = '', ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement> & { label?: string; hint?: ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      {label && <label htmlFor={id}>{label}</label>}
      <textarea id={id} {...rest} className={`textarea ${className}`} aria-describedby={hint ? `${id}-h` : undefined} />
      {hint && <div className="hint" id={`${id}-h`}>{hint}</div>}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
    </div>
  );
}
