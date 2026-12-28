require('dotenv').config();

module.exports = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '4000', 10),
  databaseUrl: process.env.DATABASE_URL,
  jwtSecret: process.env.JWT_SECRET || 'dev-insecure-secret',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '12h',
  // Global default; a programme row can override per programme.
  cashless: (process.env.CASHLESS || 'true') !== 'false',
  // Disbursement provider: 'cashless' (simulated, the pilot default) or 'fcmb'
  // (the bank adapter). Flip to 'fcmb' once FCMB credentials are wired.
  paymentProvider: process.env.PAYMENT_PROVIDER || 'cashless',
  firsAccount: { bank_code: '000016', nuban: '0000000001', name: 'FIRS WHT Remittance' },
  fcmb: {
    apiBase: process.env.FCMB_API_BASE || '',
    apiKey: process.env.FCMB_API_KEY || '',
  },
};
