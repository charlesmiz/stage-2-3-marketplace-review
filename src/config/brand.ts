export const BRAND_CONFIG = {
  name: 'ZOGBEM',
  shortTagline: 'Ilorin Okada Marketplace',
  description:
    'Ilorin hyperlocal okada ride-request marketplace with verified landmarks and mutual fare agreement.',
  pilotArea: {
    code: process.env.NEXT_PUBLIC_PILOT_AREA_CODE || 'ilorin-pilot-1',
    city: 'Ilorin',
    state: 'Kwara State',
    serviceMode: 'Okada only',
    currency: 'NGN',
    currencySymbol: '₦',
    // General city-level map viewport center for Ilorin (not a verified landmark coordinate)
    defaultMapViewport: {
      center: [8.4966, 4.5421] as [number, number],
      zoom: 13,
    },
  },
  tokens: {
    primaryNavy: '#0F2A43',
    accentAmber: '#F5A524',
    success: '#1E9E5A',
    warning: '#B26A00',
    danger: '#C93C3C',
    background: '#F4F6F8',
    surface: '#FFFFFF',
    text: '#1B2430',
  },
} as const;
