const PHONE_RE = /(?:\+91[\s\-]?|0)?([6-9]\d{4}[\s\-]?\d{5})\b/g;
const UPI_RE = /\b([a-zA-Z0-9._\-]{2,40}@(?:okaxis|okhdfcbank|okicici|oksbi|ybl|ibl|axl|paytm|upi|apl|icici|sbi|hdfcbank|kotak|fbl|indus))\b/gi;
const IFSC_RE = /\b([A-Z]{4}0[A-Z0-9]{6})\b/g;
const ACCT_RE = /(?:account(?:\s*no\.?|\s*number)?|a\/c(?:\s*no\.?)?|acct|beneficiary|remit(?:ted)?\s*to)\s*[:#\-]?\s*(\d{9,18})\b/gi;
const URL_RE = /\b((?:https?:\/\/)?[a-zA-Z0-9\-]+(?:\.[a-zA-Z0-9\-]+)*\.(?:in|co\.in|com|org|xyz|top|net|info)(?:\/[^\s,.)]*)?)\b/gi;
const AMOUNT_RE = /(?:Rs\.?|INR|₹)\s*([\d,]+)/i;
const EMAIL_IGNORE = new Set(['gmail.com', 'yahoo.com', 'outlook.com', 'hotmail.com']);

const RING_COLORS = [
  '#2563eb', '#dc2626', '#d97706', '#15803d', '#7c3aed',
  '#db2777', '#0d9488', '#ea580c', '#4f46e5', '#65a30d'
];

let state = {
  bundle: null,
  selectedRingId: null,
  showAllRings: false,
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

  const amtM = narrative.match(AMOUNT_RE);
  const amount_inr = amtM ? parseInt(amtM[1].replace(/,/g, ''), 10) || 0 : 0;
  return { entities, amount_inr };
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
        <span class="badge-muted">${ring.complaint_count} cases</span>
      </div>
      <div class="ring-typology">${ring.typology}</div>
      <div class="ring-meta">
        <span>${ring.states.length} states &middot; ${ring.shared_entities.length} shared clues</span>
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
      </div>
      <div class="stat-grid-2" style="margin-top:8px">
        <div class="mini-stat"><span>Linked Cases</span><strong>${ring.complaint_count}</strong></div>
        <div class="mini-stat"><span>Total Loss</span><strong>${formatINR(ring.total_loss_inr)}</strong></div>
        <div class="mini-stat"><span>Shared Clues</span><strong>${ring.shared_entities.length}</strong></div>
        <div class="mini-stat"><span>States Affected</span><strong>${ring.states.length}</strong></div>
      </div>
    </div>

    <div class="dossier-section">
      <h3>Connection Summary</h3>
      <ul class="evidence-list">
        ${ring.evidence_chains.map(ev => `<li>${ev}</li>`).join('')}
      </ul>
    </div>

    <div class="dossier-section">
      <h3>Reused Phone / UPI / Accounts</h3>
      <div class="entity-chip-list">
        ${ring.shared_entities.map(e => `
          <span class="entity-chip">
            <span class="kind-tag kind-${e.kind}">${e.kind.replace('BANK_ACCOUNT', 'A/C')}</span>
            <span>${e.value} (${e.ring_degree}x)</span>
          </span>
        `).join('')}
      </div>
    </div>

    <div class="dossier-section">
      <h3>Complaint Reports (${ringComplaints.length})</h3>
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
        <h3>Selected Complaint</h3>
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
        <h3>Extracted Clues</h3>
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
        <h3>Shared Clue (${nodeData.entity_kind.replace('BANK_ACCOUNT', 'Bank A/C')})</h3>
        <div class="mini-stat">
          <span>Identifier</span>
          <strong style="font-family:var(--font-mono);font-size:14px">${nodeData.label}</strong>
        </div>
        <p style="margin-top:8px;font-size:12.5px;color:var(--text-muted)">Found in <strong>${linked.length}</strong> complaints.</p>
      </div>
      <div class="dossier-section">
        <h3>Linked Reports</h3>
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
    ? 'All Detected Fraud Rings Overview'
    : `Ring Connection Map: ${state.selectedRingId}`;
  document.getElementById('graph-view-sub').textContent =
    `${elements.filter(el => !el.data.source).length} nodes, ${elements.filter(el => el.data.source).length} links`;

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
          'text-background-opacity': 0.9,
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
          'text-background-opacity': 0.9,
          'text-background-padding': '2px',
          'width': 'mapData(degree, 1, 8, 22, 42)',
          'height': 'mapData(degree, 1, 8, 22, 42)',
          'border-width': 2,
          'border-color': '#ffffff'
        }
      },
      { selector: 'node[entity_kind="BANK_ACCOUNT"]', style: { 'shape': 'diamond' } },
      { selector: 'node[entity_kind="UPI"]', style: { 'shape': 'ellipse' } },
      { selector: 'node[entity_kind="PHONE"]', style: { 'shape': 'triangle' } },
      { selector: 'node[entity_kind="DOMAIN"]', style: { 'shape': 'hexagon' } },
      {
        selector: 'edge[relation="MENTIONS"]',
        style: {
          'width': 1.6,
          'line-color': '#94a3b8',
          'opacity': 0.85,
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

  document.getElementById('btn-fit-graph').addEventListener('click', () => {
    if (state.cy) state.cy.fit(undefined, 36);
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

    return [
      {
        typology: r0.typology,
        city: 'Dehradun',
        state: 'Uttarakhand',
        narrative: `Added to a Telegram VIP stock group promising high IPO returns. Transferred Rs. 2,15,000 to UPI ${u0} before my account was blocked.`
      },
      {
        typology: r1.typology,
        city: 'Jaipur',
        state: 'Rajasthan',
        narrative: `Received a WhatsApp video call from ${p1} posing as a CBI officer over an illegal parcel and forced me to send INR 3,40,000.`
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

    const assignedRing = bestRingId || 'NEW-ISOLATED-CASE';
    state.bundle.complaints.push({
      complaint_id: newId,
      filed_at: 'Live Demo',
      city,
      state: stateName,
      typology,
      amount_inr: ext.amount_inr,
      narrative,
      predicted_ring: assignedRing,
      entities: ext.entities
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
        targetRing.evidence_chains.unshift(`LIVE LINK: ${newId} (${city}) matched existing clues in ${bestRingId}.`);
        state.selectedRingId = bestRingId;
        renderRingInspector(targetRing);
      }
    }

    renderKPIs();
    renderRingList();
    renderGraph();

    const badge = document.getElementById('live-status-badge');
    badge.textContent = bestRingId ? `Matched ${bestRingId}` : 'No Existing Ring';

    const body = document.getElementById('live-result-body');
    body.innerHTML = `
      <div class="match-banner ${bestRingId ? '' : 'new-lead'}">
        <strong style="font-size:15px">${bestRingId ? `Linked to Fraud Ring ${bestRingId}` : 'New Isolated Complaint (No Prior Match)'}</strong>
        <p style="font-size:12.5px;margin-top:4px">
          Added <code>${newId}</code> to the graph. Found ${entityMatches.length} shared identifier link(s) and ${simMatches.length} similar script match(es).
        </p>
      </div>

      <div class="dossier-section">
        <h3>Extracted Clues (${ext.entities.length})</h3>
        <div class="entity-chip-list">
          ${ext.entities.length
            ? ext.entities.map(en => `<span class="entity-chip"><span class="kind-tag kind-${en.kind}">${en.kind.replace('BANK_ACCOUNT', 'A/C')}</span>${en.value}</span>`).join('')
            : '<span class="empty-msg">No phone, UPI, bank account, or website found.</span>'}
        </div>
      </div>

      <div class="dossier-section">
        <h3>Why It Matched</h3>
        <ul class="evidence-list">
          ${entityMatches.slice(0, 5).map(m => `<li>Same ${m.entity.kind.replace('BANK_ACCOUNT', 'Bank A/C')} <code>${m.entity.value}</code> also appeared in ${m.complaint_id} (${m.ring_id})</li>`).join('')}
          ${simMatches.slice(0, 3).map(s => `<li>Similar scam wording (${Math.round(s.sim * 100)}% overlap) with ${s.complaint_id} (${s.ring_id})</li>`).join('')}
          ${(!entityMatches.length && !simMatches.length) ? '<li>No prior complaint shared these clues yet; saved as a standalone case.</li>' : ''}
        </ul>
      </div>
    `;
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
