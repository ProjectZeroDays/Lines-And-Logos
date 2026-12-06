/* seed — split from server.js; cross-module state is shared through `ctx` (see server.js). */

module.exports = function (ctx) {
ctx.seed = seed;   // hoisted: visible to modules loaded later
/* ================= SEED: fresh deployments start empty =================
   Only settings/config and reusable templates (checklists, wiki SOPs) ship by default.
   The first person to open the app creates the owner account (POST /api/setup/admin). */
function seed() {
  return {
    /* Fresh deployments start with NO users — the first person to open the app
       creates the owner account via POST /api/setup/admin (one-time, then locked).
       Set LL_DEMO_USERS=1 to seed the demo owner/crew accounts instead. */
    users: [],
    accounts: [],
    contacts: [],
    leads: [],
    quotes: [],
    jobs: [],
    /* prospect source pool — the Prospect Scout Agent verifies and promotes these into the sales pipeline.
       Public business data only (name, switchboard phone, public POC); verification stamps each check. */
    prospects: [],
    locations: [],
    locationConsents: [],          /* crew GPS pings — work-hours only, consent-gated */
    photoRequests: [],      /* client asks for job photos → approvals queue → approved album emailed */
    optOuts: [],            /* photo & reference opt-out e-sign records */
    payrollRuns: [],        /* payroll run history with per-tech progress */
    timeEntries: [],
    checklists: [
      { id: 'k1', name: 'Gym Floor Refinishing — Safety', type: 'safety', items: ['Ventilation verified', 'Dust containment sealed', 'PPE on all crew', 'Exit paths clear', 'Finish batch logged'] },
      { id: 'k2', name: 'Court Restripe — Install', type: 'install', items: ['Surface cleaned & taped', 'Game lines measured to spec', 'Paint cured 24h', 'Photos captured', 'Client walkthrough signed'] },
    ],
    checklistRuns: [],
    invoices: [],
    expenses: [],
    revenue: [],
    employees: [],
    applicants: [],
    candidates: [],
    vendors: [],
    purchaseOrders: [],
    content: [],
    campaigns: [],
    tickets: [],
    feedback: [],
    wiki: [
      { id: 'w1', title: 'Gym Floor Refinishing SOP', category: 'Operations', body: '1. Walkthrough & moisture test. 2. Seal & contain dust. 3. Drum-sand to bare wood (36→60→100 grit). 4. Tack & vacuum. 5. Base coat, abrade, finish coats. 6. Game lines to NFHS spec. 7. Cure 72h before play. 8. Client walkthrough & sign-off.' },
      { id: 'w2', title: 'Court Restripe SOP', category: 'Operations', body: '1. Clean & degrease surface. 2. Chalk-line layout to governing-body spec. 3. Tape lines. 4. Two coats acrylic striping paint. 5. Pull tape wet. 6. Cure 24h. 7. Photo documentation.' },
      { id: 'w3', title: 'Invoice & Dunning Policy', category: 'Finance', body: 'Net-30 standard. Friendly reminder at 1–7 days overdue, firm at 8–14, final at 15+. Escalate to phone call at day 10. Offer payment plans only with owner approval.' },
      { id: 'w4', title: '1099 Contractor Onboarding SOP', category: 'HR', body: 'Apply → AI screen → owner approve → portal link issued → W-9, 1099 acknowledgment, scope of work, safety agreement, offer letter signed → dispatchable.' },
    ],
    policies: [],
    approvals: [],
    payments: [],
    tasks: [],
    contracts: [],
    quoteRequests: [],
    inquiries: [],
    chats: [],
    events: [],
    reviews: [],
    gallery: [],
    inventory: [],
    inventoryTx: [],
    passwordResets: [],
    tripPlans: [], travelEvents: [],
    exitTracker: [], seoAudits: [], securityFindings: [], disclosures: [],
    workflows: [], workflowRuns: [], brandAssets: [], healLog: [],
    improvements: [], recommendations: [], launchTasks: [], jobOffers: [], disputes: [], reviews: [], licenses: [], valuations: [],
    fundingDocs: [], grantSubmissions: [], grantMatches: [],
    subscribers: [], campaigns: [], newsItems: [],
    emails: [], messages: [], reminders: [],
    notifications: [],
    filings: [],
    settings: {
      company: { name: 'Lines & Logos', phone: '', email: 'quotes@linesandlogos.com', serviceRadiusMiles: 400 },
      agent: { enabled: true, tone: 'professional', maxEmailsPerDay: 25, followUpDays: 3, autoQuote: true, autoNegotiate: true },
      quotes: { requireApproval: true, approvalEmail: 'admin@linesandlogos.com', marginPct: 35, validityDays: 30 },
      contracts: { depositPct: 50, reminderHoursBefore: 48, requireSignoff: true },
      notifications: { inApp: true, email: true, sms: false, techPhone: '', clientChannel: 'both' },
      sales: { revenueTarget: 400000, hotThreshold: 80, autoScore: true },
      finance: { overdueAfterDays: 30, autoReminders: true },
      ops: { defaultCrew: 'Crew A', checklistRequired: true },
      marketing: { serviceAreaLabel: '400-mile radius', dripIntervalDays: 7 },
      pricing: { crewDayRate: 350, mileageRate: 0.90, hotelNightly: 120, perDiemPerPersonDay: 45, truckCapacity: 3 },
      /* logistics & travel agent — owner-tunable after researching each area */
      logistics: { mpg: 14, fuelPrice: 3.60, reimburseMode: 'fuel', nightlyRate: 120, lodgingTaxPct: 14,
        perDiem: 45, tollsPerMile: 0.04, equipmentHaulRate: 1.35, maxDriveHoursPerDay: 8, bufferPct: 10,
        autoApproveDeltaUnder: 150, hotelRates: {} },
      inventory: { autoReorder: true, lowStockDefault: 20, reorderCoverDays: 30, consumptionAlerts: true },
      security: { passkeysEnabled: true, sessionHours: 12, allowClientSignup: false },
      email: { from: 'quotes@linesandlogos.com', smtpHost: '', smtpPort: 587, smtpUser: '', smtpPass: '', smsProvider: '' },
      /* flat keys used by the settings page */
      companyName: 'Lines & Logos', adminEmail: 'admin@linesandlogos.com', fromEmail: 'noreply@linesandlogos.com',
      invoiceTermsDays: 30, reminderCadence: 'friendly ≤7d · firm 8–14d · final 15d+',
      dailyCron: '07:00 America/Chicago', weeklyCron: 'Mon 08:00 America/Chicago',
      /* tax engine — QuickBooks Tax Service is the source of truth when connected */
      tax: { enabled: true, basis: 'subtotal-plus-margin', qbManaged: false, disclaimer: 'Estimated combined state + local rate. Final tax is calculated by QuickBooks at invoicing.' },
      /* third-party integrations (keys via env / connect flow — never committed) */
      integrations: {
        quickbooks: { connected: false, realmId: '', clientId: '', environment: 'sandbox', syncTax: true, lastSync: null },
        stripe:     { connected: false, publishableKey: '', webhookSecret: '', lastSync: null, mode: 'simulated' },
      },
      /* CRM agent behavior */
      crm: { surveyDelayHours: 2, followUpDays: 14, renewalWindowDays: 60, autoSurvey: true, autoInvoiceOnComplete: true },
      payroll: { defaultHourlyRate: 22, payoutDay: 'Friday', autoApproveUnderHours: 50, payPeriodDays: 14, overtimeThreshold: 40, otMultiplier: 1.5, requireHoursApproval: true },
      leadGen: { enabled: true, dailyCap: 8, states: ['TN','MS','AR','MO','AL','KY','LA','OK'], requireApprovalToSend: true, fromName: '', fromEmail: '', physicalAddress: 'Lines & Logos · Memphis, TN' },
      tracking: { enabled: true, intervalMin: 5, retentionDays: 90, requireConsent: true, onsiteRadiusM: 150 },
      /* affiliate program — commission % is owner-editable; recommendedPct is the benchmark default shown on the partners page */
      affiliate: { enabled: true, defaultPct: 10, recommendedPct: 10, minPayout: 50, cookieDays: 90, autoApprove: true, payoutDays: '1st & 15th of the month',
        tiers: { promoter: 10, creator: 12, partner: 15 },
        basis: 'completed job value (first job per referred account)',
        note: 'Benchmark: referral/promoter programs in the trades typically pay 10–20% of the first job; 10% is the recommended default at our 35% margin.' },
      /* legal entity profile — drives the Compliance & State Filings Agent */
      entity: { legalName: 'Lines & Logos LLC', entityType: 'LLC', formationState: 'TN', formationDate: '', einLast4: '',
        registeredAgent: { name: '', feePerYear: 0 },
        operatingStates: ['TN','MS','AR','MO','AL','KY','LA','OK'], foreignQualified: ['MS'] },
      aiProviders: [], agentRouting: {}, aiUsage: { date: '', byProvider: {} },
      setup: { aiConfigured: false, aiPromptedAt: null, opencodeKey: '' },
    },
    surveys: [],
    followUps: [],
    payouts: [],
    financialAlerts: [],
    crmVisitors: [],
    competitors: [],
    portals: [],
    affiliates: [],
    commissions: [],
    hirePackages: [],
    interviews: [],
    vendorCatalog: [],
    employeeOnboardings: [],
    clientOnboardings: [],
    chatLogs: [],
    activity: [],
  };
}


};
