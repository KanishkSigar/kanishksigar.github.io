const PHONE_RE = /(?:\+91[\s\-]?|0)?([6-9]\d{4}[\s\-]?\d{5})\b/g;
const UPI_RE = /\b([a-zA-Z0-9._\-]{2,40}@(?:okaxis|okhdfcbank|okicici|oksbi|ybl|ibl|axl|paytm|upi|apl|icici|sbi|hdfcbank|kotak|fbl|indus))\b/gi;
const IFSC_RE = /\b([A-Z]{4}0[A-Z0-9]{6})\b/g;
const ACCT_RE = /(?:account(?:\s*no\.?|\s*number)?|a\/c(?:\s*no\.?)?|acct|beneficiary|remit(?:ted)?\s*to)\s*[:#\-]?\s*(\d{9,18})\b/gi;
const URL_RE = /\b((?:https?:\/\/)?[a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)*\.(?:in|co\.in|com|org|xyz|top|net|info)(?:\/[^\s,.)]*)?)\b/gi;
const AMOUNT_RE = /(?:Rs\.?|INR|₹)\s*([\d,]+)/i;
const MODUS_CUES = [
  'CBI', 'TRAI', 'Customs', 'FedEx', 'Narcotics', 'Enforcement', 'SEBI',
  'IPO', 'KYC', 'AnyDesk', 'Telegram', 'WhatsApp', 'APK', 'digital arrest',
  'escrow', 'loan', 'recovery', 'tax fee', 'block trading'
];
const EMAIL_IGNORE = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com']);

const RING_COLORS = [
  '#2563eb', '#dc2626', '#d97706', '#15803d', '#7c3aed',
  '#db2777', '#0d9488', '#ea580c', '#4f46e5', '#65a30d'
];

let state = {
  bundle: null,
  selectedRingId: null,
  showAllRings: false,
  showSimEdges: true,
  cy: null,
};

function formatINR(num) {
  if (!num) return '₹0';
  if (num >= 10000000) return `₹${(num / 10000000).toFixed(2)} Cr`;
  if (num >= 100000) return `₹${(num / 100000).toFixed(2)} L`;
  return `₹${Number(num).toLocaleString('en-IN')}`;
}

function getRingColor(ringId) {
  if (!ringId || ringId.startsWith('SINGLE')) return '#64748b';
  const m = ringId.match(/\d+/);
  const idx = m ? (parseInt(m[0], 10) - 1) : 0;
  return RING_COLORS[idx % RING_COLORS.length];
}

function extractEntitiesJS(narrative) {
  const entities = [];
  const seen = new Set();
  const phoneDigitsSet = new Set();

  const add = (kind, value, canonical_id) => {
    if (!seen.has(canonical_id)) {
      seen.add(canonical_id);
      entities.push({ kind, value, canonical_id });
    }
  };

  for (const m of narrative.matchAll(PHONE_RE)) {
    const digits = m[1].replace(/\D/g, '');
    if (digits.length === 10) {
      phoneDigitsSet.add(digits);
      add('PHONE', `+91${digits}`, `PHONE:+91${digits}`);
    }
  }
  for (const m of narrative.matchAll(UPI_RE)) {
    const u = m[1].trim().toLowerCase();
    add('UPI', u, `UPI:${u}`);
  }
  for (const m of narrative.matchAll(IFSC_RE)) {
    const code = m[1].trim().toUpperCase();
    add('IFSC', code, `IFSC:${code}`);
  }
  for (const m of narrative.matchAll(ACCT_RE)) {
    const acct = m[1].trim();
    if (!phoneDigitsSet.has(acct)) {
      add('BANK_ACCOUNT', acct, `BANK_ACCOUNT:${acct}`);
    }
  }
  for (const m of narrative.matchAll(URL_RE)) {
    const raw = m[1].trim().toLowerCase().replace(/[.,;]+$/, '');
    const domain = raw.replace(/^https?:\/\//, '').split('/')[0];
    if (!EMAIL_IGNORE.has(domain) && !raw.includes('@') && !domain.startsWith('rs.') && domain.length >= 5) {
      add('DOMAIN', domain, `DOMAIN:${domain}`);
    }
  }

  const lower = narrative.toLowerCase();
  const cues = MODUS_CUES.filter(c => lower.includes(c.toLowerCase()));
  const amtM = narrative.match(AMOUNT_RE);
  const amount_inr = amtM ? parseInt(amtM[1].replace(/,/g, ''), 10) || 0 : 0;

  return { entities, cues, amount_inr };
}

function maskText(text) {
  return text
    .replace(PHONE_RE, ' <PHONE> ')
    .replace(UPI_RE, ' <UPI> ')
    .replace(IFSC_RE, ' <IFSC> ')
    .replace(ACCT_RE, ' <ACCOUNT> ')
    .replace(URL_RE, ' <URL> ')
    .replace(AMOUNT_RE, ' <AMOUNT> ');
}

function tokenVector(text) {
  const stop = new Set(['the', 'and', 'for', 'via', 'was', 'from', 'that', 'this', 'with', 'into', 'they', 'their', 'before']);
  const tokens = maskText(text).toLowerCase().match(/[a-z]{3,}/g) || [];
  const counts = new Map();
  for (const t of tokens) {
    if (!stop.has(t)) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return counts;
}

function cosineSim(vecA, vecB) {
  let dot = 0, normA = 0, normB = 0;
  for (const [k, v] of vecA) {
    normA += v * v;
    if (vecB.has(k)) dot += v * vecB.get(k);
  }
  for (const v of vecB.values()) normB += v * v;
  if (!normA || !normB) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

function initTabs() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      btn.classList.add('active');
      const target = document.getElementById(`tab-${btn.dataset.tab}`);
      if (target) target.classList.add('active');
      if (btn.dataset.tab === 'workbench' && state.cy) {
        setTimeout(() => { state.cy.resize(); state.cy.fit(undefined, 36); }, 60);
      }
    });
  });
}

function renderKPIs() {
  const s = state.bundle.summary;
  document.getElementById('kpi-complaints').textContent = s.total_complaints;
  document.getElementById('kpi-rings').textContent = s.detected_rings;
  document.getElementById('kpi-hubs').textContent = s.mule_hubs_flagged;
  document.getElementById('kpi-loss').textContent = formatINR(s.total_exposed_inr);
  document.getElementById('kpi-modularity').textContent = s.modularity_q.toFixed(3);
  document.getElementById('kpi-f1').textContent = `${(s.f1 * 100).toFixed(2)}%`;
}

function renderTypologyFilter() {
  const sel = document.getElementById('typology-filter');
  const typologies = [...new Set(state.bundle.rings.map(r => r.typology))].sort();
  typologies.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t;
    opt.textContent = t;
    sel.appendChild(opt);
  });
  sel.addEventListener('change', renderRingList);
  document.getElementById('ring-search').addEventListener('input', renderRingList);
}

function frssClass(score) {
  if (score >= 55) return 'frss-critical';
  if (score >= 40) return 'frss-high';
  return 'frss-elevated';
}

function renderRingList() {
  const q = document.getElementById('ring-search').value.trim().toLowerCase();
  const typ = document.getElementById('typology-filter').value;
  const container = document.getElementById('ring-list');
  container.innerHTML = '';

  const filtered = state.bundle.rings.filter(r => {
    if (typ !== 'ALL' && r.typology !== typ) return false;
    if (!q) return true;
    const hay = [
      r.ring_id, r.typology, ...r.cities, ...r.states,
      ...r.shared_entities.map(e => e.value)
    ].join(' ').toLowerCase();
    return hay.includes(q);
  });

  document.getElementById('ring-count-label').textContent = `${filtered.length} rings`;

  filtered.forEach(ring => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `ring-card${state.selectedRingId === ring.ring_id ? ' selected' : ''}`;
    btn.innerHTML = `
      <div class="ring-card-top">
        <span class="ring-id">${ring.ring_id}</span>
        <span class="frss-pill ${frssClass(ring.frss_score)}">FRSS ${ring.frss_score}</span>
      </div>
      <div class="ring-typology">${ring.typology}</div>
      <div class="ring-meta">
        <span>${ring.complaint_count} cases &middot; ${ring.states.length} states</span>
        <strong>${formatINR(ring.total_loss_inr)}</strong>
      </div>
    `;
    btn.addEventListener('click', () => {
      state.selectedRingId = ring.ring_id;
      state.showAllRings = false;
      document.getElementById('btn-scope-toggle').textContent = 'Show All Rings';
      document.getElementById('btn-scope-toggle').classList.remove('active');
      renderRingList();
      renderRingInspector(ring);
      renderGraph();
    });
    container.appendChild(btn);
  });
}

function renderRingInspector(ring) {
  const body = document.getElementById('inspector-body');
  const complaintLookup = new Map(state.bundle.complaints.map(c => [c.complaint_id, c]));
  const ringComplaints = ring.complaints.map(id => complaintLookup.get(id)).filter(Boolean);

  body.innerHTML = `
    <div class="dossier-section">
      <div class="ring-card-top">
        <span class="ring-id" style="font-size:15px">${ring.ring_id}: ${ring.typology}</span>
        <span class="frss-pill ${frssClass(ring.frss_score)}">FRSS ${ring.frss_score}/100</span>
      </div>
      <div class="stat-grid-2" style="margin-top:8px">
        <div class="mini-stat"><span>Linked Complaints</span><strong>${ring.complaint_count}</strong></div>
        <div class="mini-stat"><span>Cumulative Loss</span><strong>${formatINR(ring.total_loss_inr)}</strong></div>
        <div class="mini-stat"><span>Shared Mule Hubs</span><strong>${ring.shared_entities.length}</strong></div>
        <div class="mini-stat"><span>Jurisdictions</span><strong>${ring.states.length} States</strong></div>
      </div>
    </div>

    <div class="dossier-section">
      <h3>Explainable Evidence Chains</h3>
      <ul class="evidence-list">
        ${ring.evidence_chains.map(ev => `<li>${ev}</li>`).join('')}
      </ul>
    </div>

    <div class="dossier-section">
      <h3>Shared Infrastructure Hubs</h3>
      <div class="entity-chip-list">
        ${ring.shared_entities.map(e => `
          <span class="entity-chip" title="Degree Centrality: ${e.degree_centrality}">
            <span class="kind-tag kind-${e.kind}">${e.kind.replace('BANK_ACCOUNT', 'A/C')}</span>
            <span>${e.value} (${e.ring_degree}x)</span>
          </span>
        `).join('')}
      </div>
    </div>

    <div class="dossier-section">
      <h3>Affected Locations</h3>
      <p style="font-size:12.5px;color:var(--text-muted)">${ring.cities.join(', ')} (${ring.states.join(', ')})</p>
    </div>

    <div class="dossier-section">
      <h3>Linked Complaint Dockets (${ringComplaints.length})</h3>
      <div style="display:flex;flex-direction:column;gap:8px">
        ${ringComplaints.map(c => `
          <div class="complaint-item">
            <div class="complaint-item-head">
              <span>${c.complaint_id}</span>
              <span>${c.city} &middot; ${formatINR(c.amount_inr)}</span>
            </div>
            <p>${c.narrative}</p>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderNodeInspector(nodeData) {
  const body = document.getElementById('inspector-body');
  if (nodeData.node_type === 'complaint') {
    const comp = state.bundle.complaints.find(c => c.complaint_id === nodeData.id);
    if (!comp) return;
    body.innerHTML = `
      <div class="dossier-section">
        <h3>Complaint Docket</h3>
        <div class="complaint-item">
          <div class="complaint-item-head">
            <span>${comp.complaint_id}</span>
            <span>${comp.predicted_ring}</span>
          </div>
          <p style="margin-bottom:8px"><strong>${comp.typology}</strong> &middot; ${comp.city}, ${comp.state} &middot; ${formatINR(comp.amount_inr)}</p>
          <p>${comp.narrative}</p>
        </div>
      </div>
      <div class="dossier-section">
        <h3>Extracted Forensic Entities</h3>
        <div class="entity-chip-list">
          ${comp.entities.map(e => `
            <span class="entity-chip">
              <span class="kind-tag kind-${e.kind}">${e.kind.replace('BANK_ACCOUNT', 'A/C')}</span>
              <span>${e.value}</span>
            </span>
          `).join('')}
        </div>
      </div>
    `;
  } else {
    const linked = state.bundle.complaints.filter(c => c.entities.some(e => e.canonical_id === nodeData.id));
    body.innerHTML = `
      <div class="dossier-section">
        <h3>Forensic Entity Node</h3>
        <div class="mini-stat">
          <span>${nodeData.entity_kind}</span>
          <strong style="font-family:var(--font-mono);font-size:14px">${nodeData.label}</strong>
        </div>
        <p style="margin-top:8px;font-size:12.5px;color:var(--text-muted)">Referenced across <strong>${linked.length}</strong> complaints.</p>
      </div>
      <div class="dossier-section">
        <h3>Linked Complaints</h3>
        <div style="display:flex;flex-direction:column;gap:8px">
          ${linked.map(c => `
            <div class="complaint-item">
              <div class="complaint-item-head">
                <span>${c.complaint_id} (${c.predicted_ring})</span>
                <span>${formatINR(c.amount_inr)}</span>
              </div>
              <p>${c.narrative}</p>
            </div>
          `).join('')}
        </div>
      </div>
    `;
  }
}

function buildCytoscapeElements() {
  const { nodes, edges } = state.bundle.graph;
  let allowedIds = null;

  if (!state.showAllRings && state.selectedRingId) {
    const ring = state.bundle.rings.find(r => r.ring_id === state.selectedRingId);
    if (ring) {
      const compSet = new Set(ring.complaints);
      allowedIds = new Set(ring.complaints);
      edges.forEach(e => {
        if (e.relation === 'MENTIONS') {
          if (compSet.has(e.source)) allowedIds.add(e.target);
          if (compSet.has(e.target)) allowedIds.add(e.source);
        }
      });
    }
  } else {
    // In overview mode, show all ring complaints + hub entities to keep graph crisp
    const ringCompSet = new Set(
      state.bundle.complaints.filter(c => c.predicted_ring.startsWith('CL-RING')).map(c => c.complaint_id)
    );
    const hubSet = new Set(nodes.filter(n => n.node_type === 'entity' && n.is_hub).map(n => n.id));
    allowedIds = new Set([...ringCompSet, ...hubSet]);
  }

  const elements = [];
  nodes.forEach(n => {
    if (allowedIds && !allowedIds.has(n.id)) return;
    const color = n.node_type === 'complaint'
      ? getRingColor(n.ring_id)
      : (n.entity_kind === 'BANK_ACCOUNT' ? '#dc2626'
        : n.entity_kind === 'UPI' ? '#d97706'
        : n.entity_kind === 'PHONE' ? '#0d9488' : '#7c3aed');
    elements.push({
      data: {
        ...n,
        color,
        displayLabel: n.node_type === 'complaint'
          ? n.id.replace('NCRP-2026-', 'C-')
          : (n.label.length > 18 ? n.label.slice(0, 16) + '..' : n.label)
      }
    });
  });

  edges.forEach((e, idx) => {
    if (!state.showSimEdges && e.relation === 'SCRIPT_SIMILARITY') return;
    if (allowedIds && (!allowedIds.has(e.source) || !allowedIds.has(e.target))) return;
    elements.push({
      data: {
        id: `e-${idx}`,
        source: e.source,
        target: e.target,
        relation: e.relation,
        weight: e.weight,
      }
    });
  });

  return elements;
}

function renderGraph() {
  if (typeof window.cytoscape !== 'function') return;
  const elements = buildCytoscapeElements();

  document.getElementById('graph-view-title').textContent = state.showAllRings
    ? 'Full Multi-Ring Bipartite Network (Hubs & Complaints)'
    : `Subgraph Inspection: ${state.selectedRingId}`;
  document.getElementById('graph-view-sub').textContent =
    `${elements.filter(el => !el.data.source).length} nodes, ${elements.filter(el => el.data.source).length} edges`;

  if (state.cy) {
    state.cy.destroy();
  }

  state.cy = window.cytoscape({
    container: document.getElementById('cy'),
    elements,
    style: [
      {
        selector: 'node[node_type="complaint"]',
        style: {
          'shape': 'round-rectangle',
          'background-color': 'data(color)',
          'label': 'data(displayLabel)',
          'color': '#1c2a20',
          'font-size': '10px',
          'font-family': 'JetBrains Mono, monospace',
          'text-valign': 'bottom',
          'text-margin-y': 5,
          'text-background-color': '#ffffff',
          'text-background-opacity': 0.88,
          'text-background-padding': '2px',
          'width': 26,
          'height': 20,
          'border-width': 1.5,
          'border-color': '#ffffff'
        }
      },
      {
        selector: 'node[node_type="entity"]',
        style: {
          'background-color': 'data(color)',
          'label': 'data(displayLabel)',
          'color': '#1c2a20',
          'font-size': '9px',
          'font-family': 'JetBrains Mono, monospace',
          'text-valign': 'bottom',
          'text-margin-y': 4,
          'text-background-color': '#ffffff',
          'text-background-opacity': 0.88,
          'text-background-padding': '2px',
          'width': 'mapData(degree, 1, 8, 22, 42)',
          'height': 'mapData(degree, 1, 8, 22, 42)',
          'border-width': 2,
          'border-color': '#ffffff'
        }
      },
      {
        selector: 'node[entity_kind="BANK_ACCOUNT"]',
        style: { 'shape': 'diamond' }
      },
      {
        selector: 'node[entity_kind="UPI"]',
        style: { 'shape': 'ellipse' }
      },
      {
        selector: 'node[entity_kind="PHONE"]',
        style: { 'shape': 'triangle' }
      },
      {
        selector: 'node[entity_kind="DOMAIN"]',
        style: { 'shape': 'hexagon' }
      },
      {
        selector: 'edge[relation="MENTIONS"]',
        style: {
          'width': 1.6,
          'line-color': '#94a3b8',
          'opacity': 0.82,
          'curve-style': 'bezier'
        }
      },
      {
        selector: 'edge[relation="SCRIPT_SIMILARITY"]',
        style: {
          'width': 2,
          'line-color': '#d97706',
          'line-style': 'dashed',
          'opacity': 0.9,
          'curve-style': 'bezier'
        }
      },
      {
        selector: 'node:selected',
        style: {
          'border-width': 3,
          'border-color': '#1c2a20'
        }
      }
    ],
    layout: {
      name: 'cose',
      animate: false,
      nodeRepulsion: 18000,
      idealEdgeLength: 115,
      padding: 44
    }
  });

  state.cy.on('tap', 'node', evt => {
    renderNodeInspector(evt.target.data());
  });
}

function initGraphControls() {
  document.getElementById('btn-scope-toggle').addEventListener('click', e => {
    state.showAllRings = !state.showAllRings;
    e.target.textContent = state.showAllRings ? 'Back to Selected Ring' : 'Show All Rings';
    e.target.classList.toggle('active', state.showAllRings);
    renderGraph();
  });

  document.getElementById('btn-sim-toggle').addEventListener('click', e => {
    state.showSimEdges = !state.showSimEdges;
    e.target.textContent = `Script Edges: ${state.showSimEdges ? 'ON' : 'OFF'}`;
    e.target.classList.toggle('active', state.showSimEdges);
    renderGraph();
  });

  document.getElementById('btn-fit-graph').addEventListener('click', () => {
    if (state.cy) state.cy.fit(undefined, 36);
  });

  document.getElementById('btn-relayout').addEventListener('click', () => {
    if (state.cy) state.cy.layout({ name: 'cose', animate: true, nodeRepulsion: 18000, idealEdgeLength: 115, padding: 44 }).run();
  });

  document.getElementById('btn-export-dossier').addEventListener('click', () => {
    const ring = state.bundle.rings.find(r => r.ring_id === state.selectedRingId);
    if (!ring) return;
    const blob = new Blob([JSON.stringify(ring, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${ring.ring_id}_evidence_dossier.json`;
    a.click();
    URL.revokeObjectURL(url);
  });
}

function initLiveAnalyzer() {
  const form = document.getElementById('analyze-form');
  const sampleBtns = document.querySelectorAll('.sample-btn');

  const getSamples = () => {
    const r0 = state.bundle.rings[0];
    const r1 = state.bundle.rings[1] || r0;
    const u0 = r0.shared_entities.find(e => e.kind === 'UPI')?.value || r0.shared_entities[0].value;
    const p1 = r1.shared_entities.find(e => e.kind === 'PHONE')?.value || r1.shared_entities[0].value;
    const sampleComp = state.bundle.complaints.find(c => c.predicted_ring === r0.ring_id);

    return [
      {
        typology: r0.typology,
        city: 'Dehradun',
        state: 'Uttarakhand',
        narrative: `Caller posing as CBI officer demanded escrow verification of Rs. 2,15,000 via UPI ${u0} citing fake parcel seizure.`
      },
      {
        typology: r1.typology,
        city: 'Jaipur',
        state: 'Rajasthan',
        narrative: `Received WhatsApp VIP group invite from ${p1} promising institutional IPO returns. Transferred Rs. 3,40,000 before getting blocked.`
      },
      {
        typology: r0.typology,
        city: 'Kochi',
        state: 'Kerala',
        narrative: maskText(sampleComp.narrative)
          .replace('<PHONE>', '+91 9800011223')
          .replace('<UPI>', 'rotated.mule99@okaxis')
          .replace('<ACCOUNT>', '998877665544')
          .replace('<IFSC>', 'HDFC0004321')
          .replace('<URL>', 'fresh-burner-mirror.in')
          .replace('<AMOUNT>', 'Rs. 1,75,000')
      }
    ];
  };

  sampleBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const s = getSamples()[parseInt(btn.dataset.sample, 10)];
      document.getElementById('in-typology').value = s.typology;
      document.getElementById('in-city').value = s.city;
      document.getElementById('in-state').value = s.state;
      document.getElementById('in-narrative').value = s.narrative;
    });
  });

  form.addEventListener('submit', e => {
    e.preventDefault();
    const typology = document.getElementById('in-typology').value;
    const city = document.getElementById('in-city').value.trim();
    const stateName = document.getElementById('in-state').value.trim();
    const narrative = document.getElementById('in-narrative').value.trim();
    if (!narrative) return;

    const ext = extractEntitiesJS(narrative);
    const newId = `NCRP-LIVE-${state.bundle.complaints.length + 1}`;
    const extIds = new Set(ext.entities.map(en => en.canonical_id));

    // Match against existing rings via direct entity overlap + script similarity
    const ringVotes = new Map();
    const entityMatches = [];
    const simMatches = [];
    const newVec = tokenVector(narrative);

    state.bundle.complaints.forEach(c => {
      c.entities.forEach(ce => {
        if (ce.kind !== 'IFSC' && extIds.has(ce.canonical_id)) {
          entityMatches.push({ complaint_id: c.complaint_id, ring_id: c.predicted_ring, entity: ce });
          if (c.predicted_ring.startsWith('CL-RING')) {
            ringVotes.set(c.predicted_ring, (ringVotes.get(c.predicted_ring) || 0) + 1.0);
          }
        }
      });
      if (c.typology === typology) {
        const sim = cosineSim(newVec, tokenVector(c.narrative));
        if (sim >= 0.55) {
          simMatches.push({ complaint_id: c.complaint_id, ring_id: c.predicted_ring, sim });
          if (c.predicted_ring.startsWith('CL-RING')) {
            ringVotes.set(c.predicted_ring, (ringVotes.get(c.predicted_ring) || 0) + sim * 0.6);
          }
        }
      }
    });

    let bestRingId = null;
    let bestScore = 0;
    for (const [rid, sc] of ringVotes.entries()) {
      if (sc > bestScore) { bestScore = sc; bestRingId = rid; }
    }

    // Add to live state & graph
    const assignedRing = bestRingId || 'NEW-SUSPECT-LEAD';
    state.bundle.complaints.push({
      complaint_id: newId,
      filed_at: '2026-12-11 Live',
      city,
      state: stateName,
      typology,
      amount_inr: ext.amount_inr,
      narrative,
      predicted_ring: assignedRing,
      entities: ext.entities,
      cues: ext.cues
    });
    state.bundle.summary.total_complaints += 1;
    state.bundle.summary.total_exposed_inr += ext.amount_inr;

    state.bundle.graph.nodes.push({
      id: newId,
      node_type: 'complaint',
      label: newId,
      ring_id: assignedRing,
      typology,
      city,
      state: stateName,
      amount_inr: ext.amount_inr
    });

    const existingNodes = new Set(state.bundle.graph.nodes.map(n => n.id));
    ext.entities.forEach(ent => {
      if (ent.kind === 'IFSC') return;
      if (!existingNodes.has(ent.canonical_id)) {
        state.bundle.graph.nodes.push({
          id: ent.canonical_id,
          node_type: 'entity',
          entity_kind: ent.kind,
          label: ent.value,
          degree: 1,
          is_hub: false
        });
        existingNodes.add(ent.canonical_id);
      }
      state.bundle.graph.edges.push({ source: newId, target: ent.canonical_id, relation: 'MENTIONS', weight: 1.0 });
    });
    simMatches.slice(0, 3).forEach(sm => {
      state.bundle.graph.edges.push({ source: newId, target: sm.complaint_id, relation: 'SCRIPT_SIMILARITY', weight: sm.sim });
    });

    if (bestRingId) {
      const targetRing = state.bundle.rings.find(r => r.ring_id === bestRingId);
      if (targetRing) {
        targetRing.complaints.push(newId);
        targetRing.complaint_count += 1;
        targetRing.total_loss_inr += ext.amount_inr;
        if (!targetRing.cities.includes(city)) targetRing.cities.push(city);
        if (!targetRing.states.includes(stateName)) targetRing.states.push(stateName);
        targetRing.evidence_chains.unshift(`LIVE LINK: ${newId} (${city}) correlated with ${bestRingId} (score ${bestScore.toFixed(2)}).`);
        state.selectedRingId = bestRingId;
      }
    }

    renderKPIs();
    renderRingList();
    renderGraph();

    const badge = document.getElementById('live-status-badge');
    badge.textContent = bestRingId ? `Linked to ${bestRingId}` : 'Isolated Lead';

    const body = document.getElementById('live-result-body');
    body.innerHTML = `
      <div class="match-banner ${bestRingId ? '' : 'new-lead'}">
        <strong style="font-size:15px">${bestRingId ? `Correlated to Fraud Ring ${bestRingId}` : 'No Existing Ring Match (New Isolated Lead)'}</strong>
        <p style="font-size:12.5px;margin-top:4px;color:var(--text-muted)">
          Docket <code>${newId}</code> ingested into the live graph. ${entityMatches.length} direct entity link(s) and ${simMatches.length} script similarity match(es) detected.
        </p>
      </div>

      <div class="dossier-section">
        <h3>Extracted Forensic Entities (${ext.entities.length})</h3>
        <div class="entity-chip-list">
          ${ext.entities.length
            ? ext.entities.map(en => `<span class="entity-chip"><span class="kind-tag kind-${en.kind}">${en.kind.replace('BANK_ACCOUNT', 'A/C')}</span>${en.value}</span>`).join('')
            : '<span class="empty-msg">No structured identifiers detected.</span>'}
        </div>
      </div>

      <div class="dossier-section">
        <h3>Detected Modus Cues</h3>
        <div class="entity-chip-list">
          ${ext.cues.map(c => `<span class="entity-chip">${c}</span>`).join('') || '<span class="empty-msg">None</span>'}
        </div>
      </div>

      <div class="dossier-section">
        <h3>Cross-Complaint Evidence</h3>
        <ul class="evidence-list">
          ${entityMatches.slice(0, 5).map(m => `<li>Direct ${m.entity.kind} match <code>${m.entity.value}</code> shared with ${m.complaint_id} (${m.ring_id})</li>`).join('')}
          ${simMatches.slice(0, 3).map(s => `<li>Script cosine similarity (${s.sim.toFixed(2)}) with ${s.complaint_id} (${s.ring_id})</li>`).join('')}
          ${(!entityMatches.length && !simMatches.length) ? '<li>Stored as standalone suspect record pending future correlations.</li>' : ''}
        </ul>
      </div>
    `;
  });
}

function renderMetricsTab() {
  const abBody = document.querySelector('#ablation-table tbody');
  const bars = document.getElementById('ablation-bars');
  abBody.innerHTML = '';
  bars.innerHTML = '';

  state.bundle.ablation.forEach((row, idx) => {
    const isFull = idx === state.bundle.ablation.length - 1;
    const tr = document.createElement('tr');
    if (isFull) tr.className = 'highlight-row';
    tr.innerHTML = `
      <td>${row.variant}</td>
      <td>${(row.precision * 100).toFixed(2)}%</td>
      <td>${(row.recall * 100).toFixed(2)}%</td>
      <td><strong>${(row.f1 * 100).toFixed(2)}%</strong></td>
      <td>${row.ari.toFixed(4)}</td>
      <td>${row.nmi.toFixed(4)}</td>
      <td>${row.rings_detected}</td>
      <td>${row.latency_ms} ms</td>
    `;
    abBody.appendChild(tr);

    const card = document.createElement('div');
    card.className = 'bar-card';
    card.innerHTML = `
      <div class="bar-card-title">${row.variant}</div>
      <div style="font-size:12px;display:flex;justify-content:space-between"><span>F1 Score</span><strong>${(row.f1 * 100).toFixed(1)}%</strong></div>
      <div class="bar-track"><div class="bar-fill ${isFull ? 'full' : ''}" style="width:${(row.f1 * 100).toFixed(1)}%"></div></div>
      <div style="font-size:11px;color:var(--text-muted)">P: ${(row.precision * 100).toFixed(1)}% &middot; R: ${(row.recall * 100).toFixed(1)}%</div>
    `;
    bars.appendChild(card);
  });

  const hubsBody = document.querySelector('#hubs-table tbody');
  hubsBody.innerHTML = '';
  state.bundle.mule_hubs.slice(0, 10).forEach(h => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td><span class="kind-tag kind-${h.kind}">${h.kind.replace('BANK_ACCOUNT', 'A/C')}</span></td>
      <td><code>${h.value}</code></td>
      <td><strong>${h.linked_complaints}</strong></td>
      <td>${h.degree_centrality.toFixed(4)}</td>
      <td>${h.betweenness_centrality.toFixed(4)}</td>
    `;
    hubsBody.appendChild(tr);
  });

  const typWrap = document.getElementById('typology-breakdown');
  typWrap.innerHTML = '';
  const byTyp = new Map();
  state.bundle.complaints.forEach(c => {
    const cur = byTyp.get(c.typology) || { count: 0, loss: 0 };
    cur.count += 1;
    cur.loss += c.amount_inr;
    byTyp.set(c.typology, cur);
  });
  const maxLoss = Math.max(...[...byTyp.values()].map(v => v.loss), 1);
  [...byTyp.entries()].sort((a, b) => b[1].loss - a[1].loss).forEach(([typ, val]) => {
    const pct = (val.loss / maxLoss) * 100;
    const div = document.createElement('div');
    div.className = 'typ-row';
    div.innerHTML = `
      <div class="typ-row-head">
        <span><strong>${typ}</strong> (${val.count} complaints)</span>
        <span>${formatINR(val.loss)}</span>
      </div>
      <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
    `;
    typWrap.appendChild(div);
  });
}

async function boot() {
  initTabs();
  initGraphControls();
  const res = await fetch('./data/crimelink_bundle.json');
  state.bundle = await res.json();
  if (state.bundle.rings.length > 0) {
    state.selectedRingId = state.bundle.rings[0].ring_id;
  }
  renderKPIs();
  renderTypologyFilter();
  renderRingList();
  if (state.bundle.rings.length > 0) {
    renderRingInspector(state.bundle.rings[0]);
  }
  renderMetricsTab();
  initLiveAnalyzer();

  const params = new URLSearchParams(window.location.search);
  if (params.get('scope') === 'all') {
    state.showAllRings = true;
    const scopeBtn = document.getElementById('btn-scope-toggle');
    scopeBtn.textContent = 'Back to Selected Ring';
    scopeBtn.classList.add('active');
  }

  renderGraph();

  const reqTab = params.get('tab');
  if (reqTab) {
    const targetBtn = document.querySelector(`.tab-btn[data-tab="${reqTab}"]`);
    if (targetBtn) targetBtn.click();
    if (reqTab === 'analyzer' && params.get('sample') !== null) {
      const sBtn = document.querySelector(`.sample-btn[data-sample="${params.get('sample')}"]`);
      if (sBtn) sBtn.click();
      if (params.get('run') === '1') {
        document.getElementById('analyze-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
      }
    }
  }

  if (window.lucide) window.lucide.createIcons();
}

window.addEventListener('DOMContentLoaded', boot);
