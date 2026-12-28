'use client';

import { useState, type FormEvent } from 'react';
import { ArrowRight, Eye, EyeOff, Lock, ShieldCheck } from 'lucide-react';
import { BRAND_CONFIG } from '@/config/brand';
import { BrandWordmark } from '@/components/ui/BrandWordmark';
import { Button } from '@/components/ui/Button';
import { FormField } from '@/components/ui/FormField';
import { StatusIndicator } from '@/components/ui/StatusIndicator';
import { SurfaceCard } from '@/components/ui/SurfaceCard';

interface AdminSignInScreenProps {
  dbConfigured: boolean;
  busy: boolean;
  errorMessage: string | null;
  onSignIn: (email: string, password: string) => Promise<void>;
}

/**
 * A01 — Administrator Sign In.
 * 50/50 split on desktop (1440px): Navy brand/security hero left, white auth card right.
 * Preserves live POST /api/auth/login (portal: 'admin') and CSRF headers.
 */
export function AdminSignInScreen({
  dbConfigured,
  busy,
  errorMessage,
  onSignIn,
}: AdminSignInScreenProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    await onSignIn(email, password);
  }

  return (
    <div className="min-h-screen bg-canvas lg:grid lg:grid-cols-2">
      {/* Left Navy Brand & Operations Hero */}
      <section className="flex flex-col justify-between bg-brand-navy px-6 py-8 text-white sm:px-10 lg:px-14 lg:py-12">
        <div className="flex items-center justify-between gap-4">
          <BrandWordmark href="/admin" inverted />
          <span className="text-xs font-semibold tracking-wider text-brand-amber uppercase">
            Admin Console
          </span>
        </div>

        <div className="my-8 max-w-lg lg:my-0">
          <p className="text-xs font-semibold tracking-wider text-brand-amber uppercase">
            {BRAND_CONFIG.pilotArea.city} Okada Operations Governance
          </p>
          <h1 className="mt-3 text-2xl font-bold tracking-tight text-balance sm:text-4xl">
            Verified operations control for ZOGBEM.
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-white/80 sm:text-base">
            Review rider applications, approve verified okada operators, maintain Ilorin service zones and directional fare guidance, and audit privileged actions.
          </p>

          <ul className="mt-6 space-y-3 border-t border-white/15 pt-6 text-xs text-white/80 sm:text-sm">
            <li className="flex items-start gap-2.5">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber" aria-hidden="true" />
              <span>Independent server-verified administrator authentication &amp; RLS role enforcement.</span>
            </li>
            <li className="flex items-start gap-2.5">
              <Lock className="mt-0.5 h-4 w-4 shrink-0 text-brand-amber" aria-hidden="true" />
              <span>Append-only audit logging on every privileged administrative action.</span>
            </li>
          </ul>
        </div>

        <p className="text-xs text-white/60">
          Authorized ZOGBEM administrators only · Isolated from customer and rider portals
        </p>
      </section>

      {/* Right White Sign-In Surface */}
      <section className="flex items-center justify-center px-4 py-10 sm:px-8 lg:px-14">
        <div className="w-full max-w-md">
          <SurfaceCard
            kicker="Restricted Access"
            title="Administrator Sign In"
            description="Sign in with your verified administrator email and password."
          >
            {!dbConfigured && (
              <div className="mb-4">
                <StatusIndicator
                  tone="warning"
                  label="Supabase not configured"
                  detail="Configure Supabase credentials in your environment to authenticate administrators."
                />
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-4">
              <FormField
                id="admin-email"
                label="Administrator email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="admin@zogbem.example"
              />

              <FormField
                id="admin-password"
                label="Password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter administrator password"
                rightSlot={
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="inline-flex min-h-[38px] min-w-[38px] items-center justify-center rounded-lg text-ink-muted hover:bg-canvas hover:text-ink"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                }
              />

              {errorMessage && (
                <StatusIndicator
                  tone="danger"
                  label="Access denied"
                  detail={errorMessage}
                />
              )}

              <Button
                type="submit"
                variant="accent"
                size="lg"
                fullWidth
                disabled={busy}
              >
                <span>{busy ? 'Verifying administrator role...' : 'Sign in'}</span>
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </form>
          </SurfaceCard>
        </div>
      </section>
    </div>
  );
}
