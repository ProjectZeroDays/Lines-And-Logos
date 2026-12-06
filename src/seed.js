/* seed — split from server.js; cross-module state is shared through `ctx` (see server.js). */
const crypto = require('crypto');

module.exports = function (ctx) {
const { CLIENT_STEPS, EMP_STEPS, freshSteps, hash } = ctx;
ctx.seed = seed;   // hoisted: visible to modules loaded later
/* ================= SEED DATA (mirrors repo seed.ts) ================= */
function seed() {
  const now = Date.now();
  const d = (days) => new Date(now + days * 864e5).toISOString().slice(0, 10);
  return {
    /* Fresh deployments start with NO users — the first person to open the app
       creates the owner account via POST /api/setup/admin (one-time, then locked).
       Set LL_DEMO_USERS=1 to seed the demo owner/crew accounts instead. */
    users: process.env.LL_DEMO_USERS === '1' ? [
      { id: 'u1', name: 'Trey Smith', email: 'admin@linesandlogos.com', role: 'owner', pass: hash('onepaint'), token: crypto.randomBytes(24).toString('hex') },
      { id: 'u2', name: 'Crew Lead', email: 'crew@linesandlogos.com', role: 'contractor', pass: hash('crew2026'), token: crypto.randomBytes(24).toString('hex'), portalToken: 'demo-crew-token', employeeId: 'e1' },
    ] : [],
    accounts: [
      { id: 'a1', name: 'Memphis-Shelby County Schools', tier: 'A', seats: 213, city: 'Memphis, TN', renewal: d(74), goal: 'Full-facility contract — 12 gyms', notes: 'District-wide vendor registration complete.' },
      { id: 'a2', name: 'DeSoto County School District', tier: 'A', seats: 42, city: 'Southaven, MS', renewal: d(41), goal: 'Gym refresh x3 + court restripes', notes: 'Board approval cycle ~3 weeks.' },
      { id: 'a3', name: 'Bellevue Baptist Church', tier: 'B', seats: 0, city: 'Cordova, TN', renewal: d(120), goal: 'Donors wall + lobby wraps', notes: 'Facilities committee meets monthly.' },
      { id: 'a4', name: 'University of Memphis — Rec Center', tier: 'B', seats: 0, city: 'Memphis, TN', renewal: d(200), goal: 'Annual lot striping + court surfacing', notes: 'Paid first invoice same week.', affiliateCode: 'RAMSEY10' },
    ],
    contacts: [
      { id: 'c1', accountId: 'a1', name: 'Dr. Roderick Richmond', role: 'Superintendent', email: 'richmond@scsk12.org', phone: '901-555-0140', decisionMaker: true },
      { id: 'c2', accountId: 'a1', name: 'Felicia Grant', role: 'Facilities Director', email: 'grant@scsk12.org', phone: '901-555-0148', decisionMaker: false },
      { id: 'c3', accountId: 'a2', name: 'Angela Porter', role: 'Athletic Director', email: 'aporter@desotocountyschools.org', phone: '662-555-0182', decisionMaker: true },
      { id: 'c4', accountId: 'a3', name: 'Marcus Bell', role: 'Facilities Manager', email: 'mbell@bellevue.org', phone: '901-555-0127', decisionMaker: true },
      { id: 'c5', accountId: 'a4', name: 'Tasha Reed', role: 'Rec Center Ops', email: 'treed@memphis.edu', phone: '901-555-0190', decisionMaker: false },
    ],
    leads: [
      { id: 'l1', name: 'Dr. Roderick Richmond', company: 'Memphis-Shelby County Schools', score: 92, tier: 'hot', stage: 'contacted', service: 'Full Facility', source: 'Referral', nextStep: 'Send full-facility proposal' },
      { id: 'l2', name: 'Angela Porter', company: 'DeSoto County School District', score: 87, tier: 'hot', stage: 'quoted', service: 'Gym Refresh x3', source: 'Outbound', nextStep: 'Follow up on quote' },
      { id: 'l3', name: 'Marcus Bell', company: 'Bellevue Baptist Church', score: 74, tier: 'warm', stage: 'contacted', service: 'Donors Wall + Wraps', source: 'Website', nextStep: 'Schedule walkthrough' },
      { id: 'l4', name: 'Dana Whitfield', company: 'City of Little Rock Parks', score: 68, tier: 'warm', stage: 'new', service: 'Outdoor Courts (6)', source: 'Website', nextStep: 'Qualify budget' },
      { id: 'l5', name: 'Coach Reggie Sanders', company: 'Huntsville HS', score: 55, tier: 'cold', stage: 'new', service: 'Court Restripe', source: 'Cold call', nextStep: 'Send battle card' },
    ],
    quotes: [
      { id: 'q1', number: 'Q-2026-001', accountId: 'a2', title: 'DeSoto — Court Restripe x2', amount: 18900, status: 'sent', sent: d(-8), validUntil: d(22) },
      { id: 'q2', number: 'Q-2026-002', accountId: 'a1', title: 'MSCS — Full Facility Proposal', amount: 148000, status: 'draft', sent: null, validUntil: d(30) },
      { id: 'q3', number: 'Q-2026-003', accountId: 'a3', title: 'Bellevue — Donors Wall Design', amount: 24000, status: 'sent', sent: d(-3), validUntil: d(27) },
      { id: 'q4', number: 'Q-2026-004', accountId: 'a4', title: 'U of M — Lot Striping', amount: 12750, status: 'accepted', sent: d(-25), validUntil: d(-10) },
    ],
    jobs: [
      { id: 'j1', title: 'MSCS — Gym Refresh (3 gyms)', accountId: 'a1', status: 'in-progress', crew: 'Crew A', value: 86500, due: d(9), progress: 55, notes: 'Gym 1 sanded; Gym 2 base coat.', siteLat: 35.1295, siteLng: -89.9590 },
      { id: 'j2', title: 'DeSoto — Court Restripe x2', accountId: 'a2', status: 'quoted', crew: 'Crew B', value: 18900, due: d(21), progress: 0, notes: 'Awaiting PO from district.', siteLat: 34.9626, siteLng: -89.9934 },
      { id: 'j3', title: 'Bellevue — Donors Wall Design', accountId: 'a3', status: 'lead', crew: null, value: 24000, due: d(30), progress: 0, notes: 'Design mockup in review.', siteLat: 35.1067, siteLng: -89.8731 },
      { id: 'j4', title: 'U of M — Parking Lot Striping', accountId: 'a4', status: 'complete', crew: 'Crew A', value: 12750, due: d(-12), progress: 100, notes: 'Completed ahead of schedule.', siteLat: 35.1186, siteLng: -89.9375 },
    ],
    /* prospect source pool — the Prospect Scout Agent verifies and promotes these into the sales pipeline.
       Public business data only (name, switchboard phone, public POC); verification stamps each check. */
    prospects: [
      { id:'pr1', business:'Houston High School Athletics', type:'school', city:'Germantown, TN', poc:'Athletics Department', email:'athletics@houstonhigh.org', phone:'(901) 555-0161', website:'https://houstonhigh.org', status:'pool' },
      { id:'pr2', business:'Collierville Parks & Recreation', type:'parks', city:'Collierville, TN', poc:'Parks Director', email:'parks@colliervilletn.gov', phone:'(901) 555-0122', website:'https://colliervilletn.gov', status:'pool' },
      { id:'pr3', business:'Life Church — Cordova Campus', type:'church', city:'Cordova, TN', poc:'Facilities Team', email:'facilities@lifechurchcordova.org', phone:'(901) 555-0173', website:'https://lifechurchcordova.org', status:'pool' },
      { id:'pr4', business:'Southaven Recreation Department', type:'parks', city:'Southaven, MS', poc:'Rec Facilities Manager', email:'rec@southavenms.gov', phone:'(662) 555-0114', website:'https://southavenms.gov', status:'pool' },
      { id:'pr5', business:'Christian Brothers High School', type:'school', city:'Memphis, TN', poc:'Athletic Director', email:'ad@cbhs.org', phone:'(901) 555-0155', website:'https://cbhs.org', status:'pool' },
      { id:'pr6', business:'Olive Branch School District', type:'school-district', city:'Olive Branch, MS', poc:'Facilities Director', email:'facilities@obsd.k12.ms.us', phone:'(662) 555-0139', website:'https://obsd.k12.ms.us', status:'pool' },
      { id:'pr7', business:'Bartlett Parks & Rec', type:'parks', city:'Bartlett, TN', poc:'Parks Superintendent', email:'parks@bartletttn.gov', phone:'(901) 555-0187', website:'https://bartletttn.gov', status:'pool' },
      { id:'pr8', business:'Hope Presbyterian Church', type:'church', city:'Memphis, TN', poc:'Executive Pastor', email:'epastor@hopememphis.org', phone:'(901) 555-0148', website:'https://hopememphis.org', status:'pool' },
      { id:'pr9', business:'Arlington Community Schools', type:'school-district', city:'Arlington, TN', poc:'Operations Director', email:'ops@acsk-12.org', phone:'(901) 555-0195', website:'https://acsk-12.org', status:'pool' },
      { id:'pr10', business:'Rhodes College Athletics', type:'university', city:'Memphis, TN', poc:'AD Office', email:'athletics@rhodes.edu', phone:'(901) 555-0126', website:'https://rhodes.edu', status:'pool' },
      { id:'pr11', business:'Germantown Municipal Parks', type:'parks', city:'Germantown, TN', poc:'Parks Director', email:'parks@germantown-tn.gov', phone:'(901) 555-0133', website:'https://germantown-tn.gov', status:'pool' },
      { id:'pr12', business:'Second Baptist Church — East', type:'church', city:'Memphis, TN', poc:'Facilities Committee', email:'facilities@2baptisteast.org', phone:'(901) 555-0119', website:'https://2baptisteast.org', status:'pool' },
      { id:'pr13', business:'Hernando Parks Department', type:'parks', city:'Hernando, MS', poc:'Parks Director', email:'parks@hernandoms.gov', phone:'(662) 555-0177', website:'https://hernandoms.gov', status:'pool' },
      { id:'pr14', business:'Lausanne Collegiate School', type:'school', city:'Memphis, TN', poc:'Director of Facilities', email:'facilities@lausanneschool.org', phone:'(901) 555-0168', website:'https://lausanneschool.org', status:'pool' },
      { id:'pr15', business:'Millington Central High School', type:'school', city:'Millington, TN', poc:'Athletic Director', email:'ad@millingtoncentral.org', phone:'(901) 555-0141', website:'https://millingtoncentral.org', status:'pool' },
      { id:'pr16', business:'Crossfit 901 — Midtown', type:'gym', city:'Memphis, TN', poc:'Owner', email:'owner@crossfit901.com', phone:'(901) 555-0182', website:'https://crossfit901.com', status:'pool' },
      { id:'pr17', business:'West Memphis School District', type:'school-district', city:'West Memphis, AR', poc:'Facilities Director', email:'facilities@wmsd.k12.ar.us', phone:'(870) 555-0158', website:'https://wmsd.k12.ar.us', status:'pool' },
      { id:'pr18', business:'Jonesboro Parks & Recreation', type:'parks', city:'Jonesboro, AR', poc:'Rec Director', email:'parks@jonesboroar.gov', phone:'(870) 555-0124', website:'https://jonesboroar.gov', status:'pool' },
      { id:'pr19', business:'First Baptist Jackson', type:'church', city:'Jackson, TN', poc:'Executive Pastor', email:'epastor@fbcjackson.org', phone:'(731) 555-0147', website:'https://fbcjackson.org', status:'pool' },
      { id:'pr20', business:'Tupelo Public School District', type:'school-district', city:'Tupelo, MS', poc:'Facilities Director', email:'facilities@tupeloschools.com', phone:'(662) 555-0112', website:'https://tupeloschools.com', status:'pool' },
    ],
    locations: [],
    locationConsents: [],          /* crew GPS pings — work-hours only, consent-gated */
    photoRequests: [],      /* client asks for job photos → approvals queue → approved album emailed */
    optOuts: [],            /* photo & reference opt-out e-sign records */
    payrollRuns: [],        /* payroll run history with per-tech progress */
    timeEntries: [
      { id: 't1', jobId: 'j1', employeeId: 'e1', date: d(-2), hours: 8, note: 'Gym 1 sanding complete' },
      { id: 't2', jobId: 'j1', employeeId: 'e2', date: d(-2), hours: 7.5, note: 'Base coat prep' },
      { id: 't3', jobId: 'j1', employeeId: 'e1', date: d(-1), hours: 8, note: 'Gym 2 base coat' },
      { id: 't4', jobId: 'j4', employeeId: 'e3', date: d(-13), hours: 6, note: 'Lot layout + striping' },
    ],
    checklists: [
      { id: 'k1', name: 'Gym Floor Refinishing — Safety', type: 'safety', items: ['Ventilation verified', 'Dust containment sealed', 'PPE on all crew', 'Exit paths clear', 'Finish batch logged'] },
      { id: 'k2', name: 'Court Restripe — Install', type: 'install', items: ['Surface cleaned & taped', 'Game lines measured to spec', 'Paint cured 24h', 'Photos captured', 'Client walkthrough signed'] },
    ],
    checklistRuns: [
      { id: 'kr1', checklistId: 'k1', jobId: 'j1', employeeId: 'e1', date: d(-2), completed: [true, true, true, true, false] },
    ],
    invoices: [
      { id: 'i1', number: 'L&L-2026-001', accountId: 'a4', amount: 12750, status: 'paid', issued: d(-20), dueDate: d(-6), paidDate: d(-8), reminders: 0 },
      { id: 'i2', number: 'L&L-2026-002', accountId: 'a2', amount: 9450, status: 'sent', issued: d(-6), dueDate: d(24), reminders: 0 },
      { id: 'i3', number: 'L&L-2026-003', accountId: 'a1', amount: 43250, status: 'sent', issued: d(-2), dueDate: d(28), reminders: 0 },
      { id: 'i4', number: 'L&L-2026-004', accountId: 'a3', amount: 6000, status: 'overdue', issued: d(-19), dueDate: d(-5), reminders: 1 },
    ],
    expenses: [
      { id: 'x1', date: d(-15), category: 'Materials', vendor: 'Sherwin-Williams Pro', amount: 3240, note: 'Gym finish + sealer' },
      { id: 'x2', date: d(-11), category: 'Equipment', vendor: 'Sunbelt Rentals', amount: 1180, note: 'Sander rental (2 wks)' },
      { id: 'x3', date: d(-7), category: 'Fuel & Travel', vendor: null, amount: 410, note: 'Crew travel — Southaven' },
      { id: 'x4', date: d(-4), category: 'Insurance', vendor: 'Next Insurance', amount: 890, note: 'GL policy monthly' },
      { id: 'x5', date: d(-2), category: 'Materials', vendor: 'Beacon Athletics', amount: 2260, note: 'Court paint + tape' },
      { id: 'x6', date: d(-1), category: 'Materials', vendor: 'Unknown Vendor — card ending 4471', amount: 14800, note: 'Bulk coating order, no PO attached' },
    ],
    revenue: [
      { id: 'r1', date: d(-8), source: 'U of M — Lot Striping', amount: 12750, note: 'Invoice L&L-2026-001 paid' },
      { id: 'r2', date: d(-31), source: 'DeSoto — Deposit', amount: 9450, note: 'Restripe deposit' },
    ],
    employees: [
      { id: 'e1', name: 'James Carter', role: 'Floor Installer', type: '1099', w9Signed: true, rating: 4.9, skills: ['hardwood', 'sanding', 'finish', 'gym'], availability: 'full-time' },
      { id: 'e2', name: 'Miguel Torres', role: 'Vinyl / Wrap Tech', type: '1099', w9Signed: true, rating: 4.7, skills: ['vinyl', 'wraps', 'donors wall', 'signage'], availability: 'full-time' },
      { id: 'e3', name: 'Andre Boone', role: 'Striping Lead', type: '1099', w9Signed: false, rating: 4.5, skills: ['striping', 'court', 'paint', 'parking lot'], availability: 'part-time' },
    ],
    applicants: [
      { id: 'ap1', firstName: 'Darius', lastName: 'Hall', email: 'dhall@example.com', phone: '901-555-0163', position: 'Floor Installer', experience: '5', skills: 'hardwood, sanding, finish', availability: 'full-time', hasTransport: true, hasInsurance: true, coverLetter: '5 yrs gym floor refinishing across Shelby County.', references: 'Sam Ortiz, 901-234-5678', aiScore: 95, recommendation: 'strong', status: 'new', applied: d(-2) },
      { id: 'ap2', firstName: 'Kayla', lastName: 'Wright', email: 'kwright@example.com', phone: '901-555-0177', position: 'Vinyl / Wrap Tech', experience: '2', skills: 'vinyl, signage', availability: 'part-time', hasTransport: true, hasInsurance: false, coverLetter: '2 yrs sign shop vinyl work.', references: 'Lee Amos, 901-555-0111', aiScore: 70, recommendation: 'maybe', status: 'new', applied: d(-1) },
    ],
    candidates: [
      { id: 'cd1', name: 'Darius Hall', position: 'Floor Installer', stage: 'screen', score: 95, source: 'Website apply' },
      { id: 'cd2', name: 'Kayla Wright', position: 'Vinyl / Wrap Tech', stage: 'applied', score: 70, source: 'Website apply' },
      { id: 'cd3', name: 'Terrence Cole', position: 'Striping Tech', stage: 'interview', score: 82, source: 'Referral' },
    ],
    vendors: [
      { id: 'v1', name: 'Sherwin-Williams Pro', category: 'Coatings', rating: 4.8, preferred: true, lastOrder: d(-15) },
      { id: 'v2', name: 'Beacon Athletics', category: 'Court materials', rating: 4.6, preferred: true, lastOrder: d(-2) },
      { id: 'v3', name: 'Sunbelt Rentals', category: 'Equipment', rating: 4.2, preferred: false, lastOrder: d(-11) },
      { id: 'v4', name: 'FastSigns Memphis', category: 'Signage overflow', rating: 4.0, preferred: false, lastOrder: d(-60) },
    ],
    purchaseOrders: [
      { id: 'po1', number: 'PO-2026-011', vendorId: 'v2', amount: 2260, status: 'received', date: d(-2), item: 'Court paint + tape' },
      { id: 'po2', number: 'PO-2026-012', vendorId: 'v1', amount: 3450, status: 'sent', date: d(-1), item: 'Gym finish (Gym 3)' },
    ],
    content: [
      { id: 'ct1', title: 'Gym Floor Refinishing: 5 Signs It Is Time', type: 'blog', status: 'published', channel: 'website', date: d(-14), body: 'A refinished gym floor is the centerpiece of a school athletic brand. Watch for finish wear, slippery spots, faded game lines, water damage, and board cupping. Lines & Logos restores floors to competition spec — lasting impressions for years to come.' },
      { id: 'ct2', title: 'MSCS Gym Refresh — Before/After', type: 'case-study', status: 'draft', channel: 'website', date: d(3), body: 'Three Memphis gyms refreshed in nine days: sanding, base coat, game lines, and a final walkthrough with facilities staff.' },
      { id: 'ct3', title: 'Donors Walls That Actually Raise Money', type: 'blog', status: 'scheduled', channel: 'website', date: d(6), body: 'Recognition walls turn donors into repeat donors. Materials, layouts, and naming-tier strategies that work for churches and schools.' },
    ],
    campaigns: [
      { id: 'cp1', name: 'MSCS Full-Facility Push', channel: 'email', status: 'active', start: d(-10), budget: 1200, results: 'Proposal drafted; 2 meetings booked' },
      { id: 'cp2', name: 'Summer Install Window', channel: 'social', status: 'planned', start: d(20), budget: 800, results: '—' },
      { id: 'cp3', name: 'Church Facilities Outreach', channel: 'email', status: 'active', start: d(-5), budget: 400, results: '11 replies / 60 sent' },
    ],
    tickets: [
      { id: 'tk1', accountId: 'a3', subject: 'Donors wall color proof question', status: 'open', priority: 'normal', created: d(-1) },
      { id: 'tk2', accountId: 'a1', subject: 'Gym 2 humidity during cure', status: 'in-progress', priority: 'high', created: d(-2) },
      { id: 'tk3', accountId: 'a4', subject: 'Stripe reflectivity spec', status: 'resolved', priority: 'normal', created: d(-20) },
    ],
    feedback: [
      { id: 'f1', accountId: 'a4', rating: 5, comment: 'Lot looks fantastic — ahead of schedule.', date: d(-10) },
      { id: 'f2', accountId: 'a1', rating: 4, comment: 'Great progress; want daily photo updates.', date: d(-3) },
    ],
    wiki: [
      { id: 'w1', title: 'Gym Floor Refinishing SOP', category: 'Operations', body: '1. Walkthrough & moisture test. 2. Seal & contain dust. 3. Drum-sand to bare wood (36→60→100 grit). 4. Tack & vacuum. 5. Base coat, abrade, finish coats. 6. Game lines to NFHS spec. 7. Cure 72h before play. 8. Client walkthrough & sign-off.' },
      { id: 'w2', title: 'Court Restripe SOP', category: 'Operations', body: '1. Clean & degrease surface. 2. Chalk-line layout to governing-body spec. 3. Tape lines. 4. Two coats acrylic striping paint. 5. Pull tape wet. 6. Cure 24h. 7. Photo documentation.' },
      { id: 'w3', title: 'Invoice & Dunning Policy', category: 'Finance', body: 'Net-30 standard. Friendly reminder at 1–7 days overdue, firm at 8–14, final at 15+. Escalate to phone call at day 10. Offer payment plans only with owner approval.' },
      { id: 'w4', title: '1099 Contractor Onboarding SOP', category: 'HR', body: 'Apply → AI screen → owner approve → portal link issued → W-9, 1099 acknowledgment, scope of work, safety agreement, offer letter signed → dispatchable.' },
    ],
    policies: [
      { id: 'p1', name: 'Safety & PPE Policy', version: '1.2', updated: d(-30), owner: 'Trey Smith' },
      { id: 'p2', name: 'Data & Privacy Policy', version: '1.0', updated: d(-60), owner: 'Trey Smith' },
      { id: 'p3', name: 'Subcontractor Agreement Policy', version: '2.0', updated: d(-15), owner: 'Trey Smith' },
    ],
    approvals: [
      { id: 'apv1', type: 'purchase', title: 'PO-2026-012 — Sherwin-Williams gym finish', amount: 3450, requestedBy: 'James Carter', status: 'pending', created: d(-1) },
      { id: 'apv2', type: 'discount', title: 'Bellevue — 10% nonprofit discount on donors wall', amount: 2400, requestedBy: 'Trey Smith', status: 'pending', created: d(-2) },
    ],
    payments: [
      { id: 'pay1', invoiceId: 'i1', date: d(-8), amount: 12750, method: 'ACH', note: 'Paid in full' },
      { id: 'pay2', invoiceId: 'i2', date: d(-1), amount: 3000, method: 'Check', note: 'Partial — deposit' },
    ],
    tasks: [
      { id: 'ts1', title: 'Order Gym 3 finish (SW Pro)', due: d(2), done: false, assignee: 'James Carter' },
      { id: 'ts2', title: 'Send MSCS full-facility proposal', due: d(1), done: false, assignee: 'Trey Smith' },
      { id: 'ts3', title: 'DeSoto walkthrough photos to client', due: d(-1), done: true, assignee: 'Crew B' },
    ],
    contracts: [
      { id: 'c1', leadId: 'l1', title: 'Full Facility Contract — Memphis-Shelby County Schools', amount: 86500, status: 'signed', signToken: 'demo-client-token',
        body: 'Lines & Logos agrees to refinish, restripe, and brand three gymnasiums plus adjacent hallways for a fixed price of $86,500. 50% deposit on execution; balance net-30 after completion photo documentation. Client authorizes Lines & Logos to identify Client as a business reference and to photograph and share completed work for portfolio and marketing purposes unless Client opts out in writing or via the Photo & Reference Opt-Out form (gallery.html#optout).',
        signerName: 'Dr. Roderick Richmond', signedAt: new Date(now - 86400e5).toISOString(), signature: 'Roderick Richmond' },
    ],
    quoteRequests: [],
    inquiries: [
      { id: 'iq1', name: 'Coach Dana Cole', email: 'dcole@nashchristian.edu', phone: '(615) 555-0142', source: 'contact',
        message: 'We need our main gym refinished before basketball season starts in November. About 10,500 sq ft. Can you also put our new logo at center court?', status: 'analyzed',
        sentiment: 'positive', intent: 'gym refinish + center-court logo', urgency: 'high — season deadline',
        extracted: { service: 'refinish', sqft: 10500, timeline: 'before November' }, reply: '', createdAt: new Date(now - 86400e4).toISOString() },
    ],
    chats: [
      { id: 'ch1', session: 'demo-session', messages: [
        { from: 'customer', text: 'Hi — do you travel to Birmingham for court striping?', at: new Date(now - 3600e3).toISOString() },
        { from: 'agent', text: 'Yes! Birmingham is 235 miles out — well inside our 400-mile service area. A two-court restripe there typically runs about a week including travel. Want an instant quote? Head to our Get a Quote page.', at: new Date(now - 3500e3).toISOString() },
      ]},
    ],
    events: [
      { id: 'ev1', title: 'PO sent — Polyurethane Finish (36 gal)', type: 'order', at: d(-1), meta: { vendor: 'Bona US', total: 3960 } },
      { id: 'ev2', title: 'Shipping — Bona US order', type: 'shipping', at: d(4), meta: { carrier: 'FedEx Freight', eta: d(4), time: '10:30 AM', status: 'in transit' } },
      { id: 'ev3', title: 'Walkthrough — Huntsville HS', type: 'walkthrough', at: d(2), meta: { contact: 'Coach Reggie Sanders' } },
      { id: 'ev4', title: 'Job — MSCS Gym Refresh (3 gyms)', type: 'job', at: d(9), meta: { crew: 'Crew A', value: 86500 } },
      { id: 'ev5', title: 'New lead — Nashville Christian Academy', type: 'lead-new', at: new Date(now - 86400e4).toISOString().slice(0,10) },
      { id: 'ev6', title: 'Quote sent — Nashville Christian Academy', type: 'quote-sent', at: new Date(now - 43200e4).toISOString().slice(0,10) },
      { id: 'ev7', title: 'Contract signed — Memphis-Shelby County Schools', type: 'contract-signed', at: new Date(now - 86400e3).toISOString().slice(0,10) },
    ],
    reviews: [
      { id: 'rv1', author: 'Dr. Roderick Richmond', company: 'Memphis-Shelby County Schools', rating: 5, text: 'Three gyms refinished, striped, and branded in nine days. The photo documentation closed our board report for us.', photos: [], status: 'approved', createdAt: new Date(now - 86400e5).toISOString() },
      { id: 'rv2', author: 'Marcus Bell', company: 'Bellevue Baptist Church', rating: 5, text: 'The donors wall exceeded the rendering. Families stop and read it every Sunday.', photos: [], status: 'pending', createdAt: new Date(now - 86400e3).toISOString() },
    ],
    gallery: [
      { id: 'g1', jobId: 'j4', caption: 'U of Memphis — parking lot striping, before/after', url: '', status: 'approved', approval: 'signed', uploadedAt: new Date(now - 86400e5).toISOString() },
      { id: 'g2', jobId: 'j1', caption: 'MSCS Gym 1 — fresh court lines', url: '', status: 'pending', approval: 'signed', uploadedAt: new Date(now - 43200e4).toISOString() },
    ],
    inventory: [
      { id: 'inv1', name: 'Court Paint (navy)', unit: 'gal', unitCost: 48, stock: 42, reorderPoint: 20, supplier: 'Sherwin-Williams Pro' },
      { id: 'inv2', name: 'Polyurethane Finish', unit: 'gal', unitCost: 110, stock: 18, reorderPoint: 10, supplier: 'Bona US' },
      { id: 'inv3', name: 'Premium Vinyl Wrap', unit: 'sq ft', unitCost: 3.10, stock: 5200, reorderPoint: 2000, supplier: '3M Commercial' },
      { id: 'inv4', name: 'Game-Line Tape', unit: 'roll', unitCost: 12, stock: 14, reorderPoint: 25, supplier: 'Sherwin-Williams Pro' },
      { id: 'inv5', name: 'Wall Primer', unit: 'gal', unitCost: 39, stock: 25, reorderPoint: 12, supplier: 'Sherwin-Williams Pro' },
      { id: 'inv6', name: 'Donors-Wall Hardware Kit', unit: 'kit', unitCost: 180, stock: 9, reorderPoint: 6, supplier: 'GBC Enclosures' },
      { id: 'inv7', name: 'Rubber Surfacing (poured)', unit: 'sq ft', unitCost: 1.90, stock: 8800, reorderPoint: 3000, supplier: 'RubberSafe' },
    ],
    inventoryTx: [],
    passwordResets: [],
    tripPlans: [], travelEvents: [],
    exitTracker: [], seoAudits: [], securityFindings: [], disclosures: [],
    workflows: [], workflowRuns: [], brandAssets: [], healLog: [],
    improvements: [], recommendations: [], launchTasks: [], jobOffers: [], disputes: [], reviews: [], licenses: [], valuations: [],
    fundingDocs: [], grantSubmissions: [], grantMatches: [],
    subscribers: [], campaigns: [], newsItems: [],
    emails: [], messages: [], reminders: [],
    notifications: [
      { id: 'n1', channel: 'email', to: 'mbell@bellevue.org', subject: 'Friendly reminder: Invoice L&L-2026-004', status: 'sent', sentAt: new Date(now - 7200e3).toISOString(), preview: 'Hi Marcus — a friendly note that invoice L&L-2026-004 ($6,000) is past due…' },
    ],
    filings: [
      { id: 'fl1', name: 'TN Annual Report — LLC', state: 'TN', agency: 'TN Secretary of State — Business Services', dueDate: '2027-04-01', fee: 300, status: 'upcoming', filedDate: null, notes: 'Due by the 1st day of the 4th month after fiscal-year end (Apr 1 for calendar-year LLCs). $50/member, $300 minimum.' },
      { id: 'fl2', name: 'MS Annual Report — Foreign LLC', state: 'MS', agency: 'MS Secretary of State', dueDate: '2027-04-15', fee: 0, status: 'upcoming', filedDate: null, notes: 'Foreign qualification active. Annual report window Jan 1 – Apr 15; no fee for LLCs.' },
      { id: 'fl3', name: 'Registered Agent Review', state: 'TN', agency: 'TN Secretary of State — registered agent on file', dueDate: d(58), fee: 0, status: 'upcoming', filedDate: null, notes: 'Self-appointed agent — confirm the address on file is current; update via SoS change-of-agent form if moved.' },
      { id: 'fl4', name: 'AR Foreign Qualification', state: 'AR', agency: 'AR Secretary of State — Business & Commercial Services', dueDate: d(21), fee: 300, status: 'recommended', filedDate: null, notes: 'Jobs booked inside Arkansas — file the Application for Certificate of Authority before work commences. Unregistered foreign LLCs cannot maintain a suit in AR courts.' },
      { id: 'fl5', name: 'Shelby County Business Tax License', state: 'TN', agency: 'Shelby County Clerk', dueDate: '2027-01-31', fee: 15, status: 'filed', filedDate: d(-320), notes: 'Minimal business license — renews annually with the TN business tax return.' },
    ],
    settings: {
      company: { name: 'Lines & Logos', phone: 'info@linesandlogos.team', email: 'quotes@linesandlogos.com', serviceRadiusMiles: 400 },
      agent: { enabled: true, tone: 'professional', maxEmailsPerDay: 25, followUpDays: 3, autoQuote: true, autoNegotiate: true },
      quotes: { requireApproval: true, approvalEmail: 'admin@linesandlogos.com', marginPct: 35, validityDays: 30 },
      contracts: { depositPct: 50, reminderHoursBefore: 48, requireSignoff: true },
      notifications: { inApp: true, email: true, sms: false, techPhone: 'info@linesandlogos.team', clientChannel: 'both' },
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
      leadGen: { enabled: true, dailyCap: 8, states: ['TN','MS','AR','MO','AL','KY','LA','OK'], requireApprovalToSend: true, fromName: 'Trey Smith', fromEmail: 'info@linesandlogos.team', physicalAddress: 'Lines & Logos · Memphis, TN' },
      tracking: { enabled: true, intervalMin: 5, retentionDays: 90, requireConsent: true, onsiteRadiusM: 150 },
      /* affiliate program — commission % is owner-editable; recommendedPct is the benchmark default shown on the partners page */
      affiliate: { enabled: true, defaultPct: 10, recommendedPct: 10, minPayout: 50, cookieDays: 90, autoApprove: true, payoutDays: '1st & 15th of the month',
        tiers: { promoter: 10, creator: 12, partner: 15 },
        basis: 'completed job value (first job per referred account)',
        note: 'Benchmark: referral/promoter programs in the trades typically pay 10–20% of the first job; 10% is the recommended default at our 35% margin.' },
      /* legal entity profile — drives the Compliance & State Filings Agent */
      entity: { legalName: 'Lines & Logos LLC', entityType: 'LLC', formationState: 'TN', formationDate: '2025-03-12', einLast4: '4821',
        registeredAgent: { name: 'Trey Smith (self-appointed)', feePerYear: 0 },
        operatingStates: ['TN','MS','AR','MO','AL','KY','LA','OK'], foreignQualified: ['MS'] },
      aiProviders: [], agentRouting: {}, aiUsage: { date: '', byProvider: {} },
      setup: { aiConfigured: false, aiPromptedAt: null, opencodeKey: '' },
    },
    surveys: [
      { id: 'sv1', token: 'demo-survey-token', accountId: 'a4', jobId: 'j4', sentAt: new Date(now - 9*864e5).toISOString(), status: 'responded', rating: 5, comment: 'Flawless — the lot looks brand new and the crew was gone before Monday classes.', respondedAt: new Date(now - 8*864e5).toISOString() },
    ],
    followUps: [
      { id: 'fu1', accountId: 'a3', type: 'survey', status: 'open', note: 'Bellevue — donors wall job complete; survey not yet sent', due: d(1), createdAt: new Date(now - 864e5).toISOString() },
    ],
    payouts: [],
    financialAlerts: [],
    crmVisitors: [],
    competitors: [
      { id: 'co1', name: 'Hussey / GameDay Surfaces', focus: 'National gym floor franchise', pricingNote: 'Premium pricing, 10–15% above regional', lastMove: 'Running fall refinishing promo in TN districts', moveDate: d(-6), threat: 'high' },
      { id: 'co2', name: 'Mid-South Court Co.', focus: 'Regional court striping', pricingNote: 'Budget pricing, limited design services', lastMove: 'Hired 2 striping techs (job posts)', moveDate: d(-12), threat: 'medium' },
      { id: 'co3', name: 'Signarama Memphis', focus: 'Signage & wraps only', pricingNote: 'Comparable on wraps; no athletic surfaces', lastMove: 'Launched school-spirit wrap package', moveDate: d(-20), threat: 'medium' },
    ],
    portals: [
      { token: 'demo-crew-token', name: 'Crew Lead', docs: [
        { name: 'W-9', signed: false }, { name: '1099 Acknowledgment', signed: false },
        { name: 'Scope of Work', signed: false }, { name: 'Safety Agreement', signed: false }, { name: 'Offer Letter', signed: false },
      ]},
    ],
    affiliates: [
      { id: 'af1', name: 'Coach Mike Ramsey', email: 'mramsey@example.com', phone: '901-555-0188', type: 'promoter', code: 'RAMSEY10', token: 'demo-affiliate-token', pct: null, status: 'active', payoutMethod: 'ACH •••• 4471', audience: 'PE coaches & athletic directors across Shelby County', createdAt: d(-30) },
    ],
    commissions: [
      { id: 'cm1', affiliateId: 'af1', jobId: 'j4', invoiceId: null, title: 'U of M — Parking Lot Striping', basis: 12750, pct: 10, amount: 1275, status: 'paid', createdAt: d(-10), paidAt: d(-8) },
      { id: 'cm2', affiliateId: 'af1', jobId: 'j1', invoiceId: null, title: 'MSCS — Gym Refresh (3 gyms)', basis: 86500, pct: 10, amount: 8650, status: 'pending', createdAt: d(-2) },
    ],
    hirePackages: [],
    interviews: [
      { id: 'iv1', packageId: null, applicantId: 'cd3', name: 'Terrence Cole', position: 'Striping Tech', when: d(1) + 'T14:00:00', link: 'https://meet.linesandlogos.com/iv-terrence', status: 'scheduled', createdAt: d(-1) },
    ],
    vendorCatalog: [
      { id: 'vc1', material: 'Court Paint (navy)', vendor: 'Sherwin-Williams Pro', unitPrice: 48, shipDays: 3, carrier: 'FedEx Freight' },
      { id: 'vc2', material: 'Court Paint (navy)', vendor: 'Beacon Athletics', unitPrice: 45, shipDays: 5, carrier: 'UPS Freight' },
      { id: 'vc3', material: 'Court Paint (navy)', vendor: 'PPG Paints', unitPrice: 50, shipDays: 2, carrier: 'FedEx Freight' },
      { id: 'vc4', material: 'Polyurethane Finish', vendor: 'Bona US', unitPrice: 110, shipDays: 4, carrier: 'FedEx Freight' },
      { id: 'vc5', material: 'Polyurethane Finish', vendor: 'Sherwin-Williams Pro', unitPrice: 118, shipDays: 3, carrier: 'FedEx Freight' },
      { id: 'vc6', material: 'Polyurethane Finish', vendor: 'Basic Coatings', unitPrice: 104, shipDays: 7, carrier: 'XPO Logistics' },
      { id: 'vc7', material: 'Premium Vinyl Wrap', vendor: '3M Commercial', unitPrice: 3.10, shipDays: 5, carrier: 'UPS Freight' },
      { id: 'vc8', material: 'Premium Vinyl Wrap', vendor: 'Avery Dennison', unitPrice: 2.95, shipDays: 6, carrier: 'XPO Logistics' },
      { id: 'vc9', material: 'Premium Vinyl Wrap', vendor: 'Orafol', unitPrice: 2.80, shipDays: 8, carrier: 'Estes Express' },
      { id: 'vc10', material: 'Game-Line Tape', vendor: 'Sherwin-Williams Pro', unitPrice: 12, shipDays: 3, carrier: 'FedEx Freight' },
      { id: 'vc11', material: 'Game-Line Tape', vendor: 'Beacon Athletics', unitPrice: 11, shipDays: 5, carrier: 'UPS Freight' },
      { id: 'vc12', material: 'Wall Primer', vendor: 'Sherwin-Williams Pro', unitPrice: 39, shipDays: 3, carrier: 'FedEx Freight' },
      { id: 'vc13', material: 'Wall Primer', vendor: 'PPG Paints', unitPrice: 36, shipDays: 4, carrier: 'FedEx Freight' },
      { id: 'vc14', material: 'Donors-Wall Hardware Kit', vendor: 'GBC Enclosures', unitPrice: 180, shipDays: 6, carrier: 'XPO Logistics' },
      { id: 'vc15', material: 'Donors-Wall Hardware Kit', vendor: 'FastSigns Memphis', unitPrice: 195, shipDays: 4, carrier: 'UPS Freight' },
      { id: 'vc16', material: 'Rubber Surfacing (poured)', vendor: 'RubberSafe', unitPrice: 1.90, shipDays: 7, carrier: 'Estes Express' },
      { id: 'vc17', material: 'Rubber Surfacing (poured)', vendor: 'PlayCore', unitPrice: 2.05, shipDays: 5, carrier: 'XPO Logistics' },
    ],
    employeeOnboardings: [
      { id: 'eo1', name: 'Andre Boone', role: 'Striping Lead', email: 'aboone@example.com', phone: '901-555-0143', type: '1099', availability: 'part-time', startDate: d(3), status: 'in-progress',
        steps: EMP_STEPS.map(s => ({ ...s, done: ['offer','portal'].includes(s.key) })), notes: 'Promoted from applicant pool — strong references.', created: d(-4) },
      { id: 'eo2', name: 'Darius Hall', role: 'Floor Installer', email: 'dhall@example.com', phone: '901-555-0163', type: '1099', availability: 'full-time', startDate: d(7), status: 'not-started',
        steps: freshSteps(EMP_STEPS), notes: 'AI screen 95 — approved, awaiting paperwork.', created: d(-1) },
    ],
    clientOnboardings: [
      { id: 'cb1', company: 'DeSoto County School District', contact: 'Angela Porter', email: 'aporter@desotocountyschools.org', phone: '662-555-0182', service: 'Gym Refresh x3 + restripes', value: 18900, startDate: d(14), status: 'in-progress',
        steps: CLIENT_STEPS.map(s => ({ ...s, done: ['kickoff','contract','deposit'].includes(s.key) })), notes: 'Board-approved PO expected before walkthrough.', created: d(-6) },
      { id: 'cb2', company: 'City of Little Rock Parks', contact: 'Dana Whitfield', email: 'dwhitfield@littlerock.gov', phone: '501-555-0122', service: 'Outdoor Courts (6)', value: 41000, startDate: d(21), status: 'not-started',
        steps: freshSteps(CLIENT_STEPS), notes: 'Budget qualified — waiting on council sign-off.', created: d(-2) },
    ],
    chatLogs: [],
    activity: [
      { t: new Date(now - 3600e3).toISOString(), msg: 'Lead Score Agent scored Angela Porter 87 (hot)' },
      { t: new Date(now - 7200e3).toISOString(), msg: 'Invoice Reminder Agent sent friendly reminder for L&L-2026-004' },
      { t: new Date(now - 10800e3).toISOString(), msg: 'Job Dispatch Agent matched Crew B to DeSoto restripe' },
      { t: new Date(now - 86400e3).toISOString(), msg: 'Competitor Watch Agent flagged Hussey fall promo in TN districts' },
      { t: new Date(now - 90000e3).toISOString(), msg: 'Daily Ops Agent generated morning brief' },
    ],
  };
}


};
