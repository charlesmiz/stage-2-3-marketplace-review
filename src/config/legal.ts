/**
 * ZOGBEM Public Website & Legal Document Configuration
 *
 * IMPORTANT: Replace every bracketed placeholder below with verified legal,
 * operational, and contact details before submitting ZOGBEM for Google OAuth
 * branding verification or publishing legal notices to the public.
 */

export const LEGAL_PLACEHOLDERS = {
  operatorName: 'Chukwuma Charlesmary',
  operatingAddress: 'EFCC Old Office, Tanke Junction, Ilorin',
  privacyEmail: 'Chukwumacharlesmary8@gmail.com',
  supportEmail: 'charlesmary.tech@gmail.com',
  supportPhone: '08133204861',
  dataProtectionContact: '[DATA_PROTECTION_CONTACT_NAME_OR_ROLE]',
  websiteUrl: 'https://zogbem.vercel.app',
  effectiveDate: 'February 22, 2027',
  lastUpdatedDate: 'December 28, 2026',
  governingCourts: '[GOVERNING_JURISDICTION_COURTS_NIGERIA]',
} as const;

export function isUnfilledPlaceholder(value: string): boolean {
  return /^\[[A-Z0-9_]+\]$/.test(value.trim());
}

export interface LegalPlaceholderDescriptor {
  key: keyof typeof LEGAL_PLACEHOLDERS;
  placeholder: string;
  usedOn: readonly ('/about' | '/privacy' | '/terms')[];
  description: string;
}

export const OUTSTANDING_LEGAL_PLACEHOLDERS: readonly LegalPlaceholderDescriptor[] = [
  {
    key: 'operatorName',
    placeholder: LEGAL_PLACEHOLDERS.operatorName,
    usedOn: ['/about', '/privacy', '/terms'],
    description:
      'Full legal name of the operator or registered business entity operating ZOGBEM.',
  },
  {
    key: 'operatingAddress',
    placeholder: LEGAL_PLACEHOLDERS.operatingAddress,
    usedOn: ['/privacy', '/terms'],
    description:
      'Verified physical business or correspondence address in Nigeria for legal and privacy notices.',
  },
  {
    key: 'privacyEmail',
    placeholder: LEGAL_PLACEHOLDERS.privacyEmail,
    usedOn: ['/about', '/privacy', '/terms'],
    description:
      'Monitored email inbox for privacy enquiries, data access, correction, and deletion requests (also required for Google OAuth branding review).',
  },
  {
    key: 'supportEmail',
    placeholder: LEGAL_PLACEHOLDERS.supportEmail,
    usedOn: ['/about', '/terms'],
    description:
      'Monitored user support email address shown on the OAuth consent screen and Terms of Service.',
  },
  {
    key: 'supportPhone',
    placeholder: LEGAL_PLACEHOLDERS.supportPhone,
    usedOn: ['/privacy', '/terms'],
    description:
      'Optional Nigerian operational support telephone line for urgent ride or safety escalations.',
  },
  {
    key: 'dataProtectionContact',
    placeholder: LEGAL_PLACEHOLDERS.dataProtectionContact,
    usedOn: ['/privacy'],
    description:
      'Named individual or designated role responsible for handling Nigeria Data Protection Act (NDPA) enquiries.',
  },
  {
    key: 'websiteUrl',
    placeholder: LEGAL_PLACEHOLDERS.websiteUrl,
    usedOn: ['/privacy', '/terms'],
    description:
      'Canonical production domain URL (for example, https://your-domain.com) matching your Google OAuth verified domain.',
  },
  {
    key: 'effectiveDate',
    placeholder: LEGAL_PLACEHOLDERS.effectiveDate,
    usedOn: ['/privacy', '/terms'],
    description:
      'Calendar date on which the Privacy Policy and Terms of Service take effect.',
  },
  {
    key: 'lastUpdatedDate',
    placeholder: LEGAL_PLACEHOLDERS.lastUpdatedDate,
    usedOn: ['/privacy', '/terms'],
    description:
      'Calendar date of the latest approved revision to the legal notices.',
  },
  {
    key: 'governingCourts',
    placeholder: LEGAL_PLACEHOLDERS.governingCourts,
    usedOn: ['/terms'],
    description:
      'Designated Nigerian state courts (for example, the courts of Kwara State, Nigeria) for formal dispute resolution.',
  },
] as const;

export const PUBLIC_ROUTES = {
  about: '/about',
  customerPortal: '/',
  riderPortal: '/rider',
  privacy: '/privacy',
  terms: '/terms',
} as const;
