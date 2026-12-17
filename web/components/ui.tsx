import { Slot } from '@radix-ui/react-slot';
import type { ComponentProps } from 'react';

type ButtonProps = ComponentProps<'button'> & { variant?: 'primary' | 'secondary', asChild?: boolean };

export function Button({ asChild = false, variant = 'primary', className = '', type = 'button', ...props }: ButtonProps) {
  const Control = asChild ? Slot : 'button';
  return (
    <Control {...props} type={asChild ? undefined : type} data-variant={variant} className={`noct-action ${className}`} />
  );
}

export function Card({ className = '', ...props }: ComponentProps<'div'>) {
  return <div {...props} className={`noct-card ${className}`} />;
}

export function Input({ className = '', ...props }: ComponentProps<'input'>) {
  return <input {...props} className={`noct-input ${className}`} />;
}

export function Badge({ variant = 'rarity', children }: { variant?: 'rarity' | 'success' | 'warning', children: React.ReactNode }) {
  return <span className="noct-badge" data-variant={variant}>{children}</span>;
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div aria-hidden className={`noct-skeleton ${className}`} />;
}
