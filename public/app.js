const els = {
  statusBanner: document.getElementById('status-banner'),
  agentBalance: document.getElementById('agent-balance'),
  agentPubkey: document.getElementById('agent-pubkey'),
  agentExplorer: document.getElementById('agent-explorer'),
  merchantBalance: document.getElementById('merchant-balance'),
  merchantPubkey: document.getElementById('merchant-pubkey'),
  merchantExplorer: document.getElementById('merchant-explorer'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnFund: document.getElementById('btn-fund'),
  policyForm: document.getElementById('policy-form'),
  maxPerCall: document.getElementById('max-per-call'),
  dailyBudget: document.getElementById('daily-budget'),
  endpointCheckboxes: document.getElementById('endpoint-checkboxes'),
  budgetSummary: document.getElementById('budget-summary'),
  budgetPct: document.getElementById('budget-pct'),
  budgetProgress: document.getElementById('budget-progress'),
  callForm: document.getElementById('call-form'),
  endpointSelect: document.getElementById('endpoint-select'),
  endpointDescription: document.getElementById('endpoint-description'),
  payloadField: document.getElementById('payload-field'),
  requestBody: document.getElementById('request-body'),
  btnRunCall: document.getElementById('btn-run-call'),
  btnTestGuardrail: document.getElementById('btn-test-guardrail'),
  tracePanel: document.getElementById('trace-panel'),
  traceTitle: document.getElementById('trace-title'),
  traceLatency: document.getElementById('trace-latency'),
  traceList: document.getElementById('trace-list'),
  responseJson: document.getElementById('response-json'),
  receiptsTbody: document.getElementById('receipts-tbody'),
  gatewayStats: document.getElementById('gateway-stats'),
};

let currentState = null;

function setBanner(message, tone = 'ok') {
  els.statusBanner.hidden = false;
  els.statusBanner.className = `status-banner ${tone}`;
  els.statusBanner.textContent = message;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatXlm(val) {
  const num = Number(val);
  if (Number.isNaN(num)) return String(val);
  return `${num.toFixed(4)} XLM`;
}

function syncSelectedEndpointMeta() {
  if (!currentState) return;
  const selectedPath = els.endpointSelect.value;
  const ep = currentState.endpoints.find((e) => e.path === selectedPath);
  if (!ep) return;

  els.endpointDescription.textContent = `${ep.method} ${ep.path} · Price: ${Number(ep.priceXlm).toFixed(2)} XLM — ${ep.description}`;
  if (ep.method === 'POST') {
    els.payloadField.hidden = false;
    els.requestBody.value = JSON.stringify(ep.sampleBody ?? {}, null, 2);
  } else {
    els.payloadField.hidden = true;
    els.requestBody.value = '';
  }
}

function renderState(state) {
  currentState = state;

  // Wallets
  els.agentBalance.textContent = state.wallets.agent.exists
    ? formatXlm(state.wallets.agent.balanceXlm)
    : 'Unfunded (0 XLM)';
  els.agentPubkey.textContent = state.wallets.agent.publicKey;
  els.agentExplorer.href = state.wallets.agent.explorerUrl;

  els.merchantBalance.textContent = state.wallets.merchant.exists
    ? formatXlm(state.wallets.merchant.balanceXlm)
    : 'Unfunded (0 XLM)';
  els.merchantPubkey.textContent = state.wallets.merchant.publicKey;
  els.merchantExplorer.href = state.wallets.merchant.explorerUrl;

  // Policy & Budget
  els.maxPerCall.value = Number(state.policy.maxPerCallXlm).toFixed(2);
  els.dailyBudget.value = Number(state.policy.dailyBudgetXlm).toFixed(2);
  els.budgetSummary.textContent = `24h Spend: ${Number(state.budget.spentLast24hXlm).toFixed(2)} / ${Number(state.budget.dailyBudgetXlm).toFixed(2)} XLM`;
  els.budgetPct.textContent = `${state.budget.utilizationPct.toFixed(1)}%`;
  els.budgetProgress.value = state.budget.utilizationPct;
  els.gatewayStats.textContent = `${state.gatewayStats.redeemedTransactions} redeemed txs`;

  // Allowed endpoint checkboxes
  els.endpointCheckboxes.innerHTML = '';
  for (const ep of state.endpoints) {
    const checked =
      state.policy.allowedEndpoints.includes('*') ||
      state.policy.allowedEndpoints.includes(ep.path);
    const label = document.createElement('label');
    label.className = 'checkbox-item';
    label.innerHTML = `
      <input type="checkbox" name="allowedEndpoint" value="${escapeHtml(ep.path)}" ${checked ? 'checked' : ''} />
      <span><code>${escapeHtml(ep.path)}</code> (${Number(ep.priceXlm).toFixed(2)} XLM)</span>
    `;
    els.endpointCheckboxes.appendChild(label);
  }

  // Endpoint dropdown (preserve selection)
  const prevValue = els.endpointSelect.value;
  els.endpointSelect.innerHTML = '';
  for (const ep of state.endpoints) {
    const opt = document.createElement('option');
    opt.value = ep.path;
    opt.textContent = `${ep.method} ${ep.path} — ${Number(ep.priceXlm).toFixed(2)} XLM`;
    els.endpointSelect.appendChild(opt);
  }
  if (prevValue && state.endpoints.some((e) => e.path === prevValue)) {
    els.endpointSelect.value = prevValue;
  }
  syncSelectedEndpointMeta();

  renderReceipts(state.receipts);
}

function renderReceipts(receipts) {
  if (!receipts || receipts.length === 0) {
    els.receiptsTbody.innerHTML =
      '<tr><td colspan="6" class="empty-cell">No autonomous calls executed yet. Complete Step 1 and Step 3 above!</td></tr>';
    return;
  }

  els.receiptsTbody.innerHTML = receipts
    .map((r) => {
      const timeStr = new Date(r.timestamp).toLocaleTimeString();
      const proofCell = r.txHash
        ? `<a class="explorer-link" href="${escapeHtml(r.explorerUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(r.txHash.slice(0, 14))}… (Ledger #${escapeHtml(r.ledger ?? '?')}) ↗</a>`
        : `<span class="hint">${escapeHtml(r.policyEvaluation?.ruleTriggered ?? r.error ?? 'No tx sent')}</span>`;

      const replayBtn =
        r.status === 'PAID_AND_UNLOCKED' && r.txHash
          ? `<button type="button" class="btn btn-secondary btn-sm btn-replay" data-endpoint="${escapeHtml(r.endpoint)}" data-method="${escapeHtml(r.method)}" data-tx="${escapeHtml(r.txHash)}" data-challenge="${escapeHtml(r.challengeId)}">Test Replay (409)</button>`
          : '<span class="hint">—</span>';

      return `
        <tr>
          <td>${escapeHtml(timeStr)}</td>
          <td><code>${escapeHtml(r.method)} ${escapeHtml(r.endpoint)}</code></td>
          <td>${Number(r.amountXlm).toFixed(2)} XLM</td>
          <td><span class="status-chip status-${escapeHtml(r.status)}">${escapeHtml(r.status)}</span></td>
          <td>${proofCell}</td>
          <td>${replayBtn}</td>
        </tr>
      `;
    })
    .join('');
}

function renderTrace(result) {
  els.tracePanel.hidden = false;
  els.traceTitle.textContent = result.ok
    ? 'Live Protocol Trace — Settled & Unlocked (HTTP 200)'
    : result.blockedByPolicy
      ? 'Live Protocol Trace — Blocked by Spend-Policy Firewall (0 XLM Spent)'
      : `Live Protocol Trace — HTTP ${result.httpStatus}`;
  els.traceLatency.textContent = `${result.latencyMs} ms`;

  els.traceList.innerHTML = (result.trace ?? [])
    .map((step) => {
      const explorerHtml = step.data?.explorerUrl
        ? ` · <a class="explorer-link" href="${escapeHtml(step.data.explorerUrl)}" target="_blank" rel="noopener noreferrer">Inspect on Stellar Expert ↗</a>`
        : '';
      return `
        <li class="trace-item phase-${escapeHtml(step.phase)}">
          <div class="trace-item-top">
            <span>${step.step}. ${escapeHtml(step.title)}</span>
            <span class="badge">${escapeHtml(step.phase)}</span>
          </div>
          <p class="trace-item-detail">${escapeHtml(step.detail)}${explorerHtml}</p>
        </li>
      `;
    })
    .join('');

  els.responseJson.textContent = JSON.stringify(
    {
      ok: result.ok,
      httpStatus: result.httpStatus,
      blockedByPolicy: result.blockedByPolicy,
      policyEvaluation: result.policyEvaluation,
      receipt: result.receipt,
      payload: result.payload,
      error: result.error,
    },
    null,
    2,
  );
}

async function fetchState() {
  const res = await fetch('/demo/state');
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || 'Failed to load dashboard state');
  renderState(data);
}

async function runAutonomousCall(endpoint, bodyOverride) {
  els.btnRunCall.disabled = true;
  els.btnTestGuardrail.disabled = true;
  setBanner(`Executing autonomous x402 flow for ${endpoint} on Stellar Testnet…`, 'ok');

  try {
    let body = bodyOverride;
    if (body === undefined && !els.payloadField.hidden && els.requestBody.value.trim()) {
      body = JSON.parse(els.requestBody.value);
    }

    const res = await fetch('/demo/agent-call', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint, body }),
    });
    const data = await res.json();
    renderTrace(data);

    if (data.ok) {
      setBanner(
        `Paid ${Number(data.receipt?.proof?.amountXlm ?? 0).toFixed(2)} XLM on Stellar Testnet and unlocked ${endpoint} (Ledger #${data.receipt?.proof?.ledger})!`,
        'ok',
      );
    } else if (data.blockedByPolicy) {
      setBanner(`Spend-Policy Firewall BLOCKED ${endpoint}: ${data.error} (0 XLM spent!)`, 'warn');
    } else {
      setBanner(`Call failed (${data.httpStatus}): ${data.error ?? 'Unknown error'}`, 'error');
    }

    await fetchState();
  } catch (err) {
    setBanner(`Error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    els.btnRunCall.disabled = false;
    els.btnTestGuardrail.disabled = false;
  }
}

els.btnRefresh.addEventListener('click', async () => {
  try {
    setBanner('Refreshing Stellar Testnet balances from Horizon…', 'ok');
    await fetchState();
    setBanner('Balances and audit ledger synced with Stellar Testnet Horizon.', 'ok');
  } catch (err) {
    setBanner(`Refresh failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
});

els.btnFund.addEventListener('click', async () => {
  els.btnFund.disabled = true;
  setBanner('Requesting 10,000 Testnet XLM from Stellar Friendbot for Agent & Merchant wallets…', 'ok');
  try {
    const res = await fetch('/demo/fund', { method: 'POST' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.message || 'Friendbot funding failed');
    }
    await fetchState();
    setBanner(
      `Stellar Testnet wallets ready! Agent: ${formatXlm(data.agent.balanceXlm)} · Merchant: ${formatXlm(data.merchant.balanceXlm)}`,
      'ok',
    );
  } catch (err) {
    setBanner(`Friendbot error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    els.btnFund.disabled = false;
  }
});

els.policyForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const checked = Array.from(
    els.endpointCheckboxes.querySelectorAll('input[name="allowedEndpoint"]:checked'),
  ).map((input) => input.value);

  try {
    const res = await fetch('/demo/policy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        maxPerCallXlm: String(els.maxPerCall.value),
        dailyBudgetXlm: String(els.dailyBudget.value),
        allowedEndpoints: checked,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error(data.message || 'Failed to update policy');
    await fetchState();
    setBanner(
      `Spend Policy updated: max ${Number(data.policy.maxPerCallXlm).toFixed(2)} XLM/call, ${Number(data.policy.dailyBudgetXlm).toFixed(2)} XLM/24h.`,
      'ok',
    );
  } catch (err) {
    setBanner(`Policy update failed: ${err instanceof Error ? err.message : String(err)}`, 'error');
  }
});

els.endpointSelect.addEventListener('change', syncSelectedEndpointMeta);

els.callForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  await runAutonomousCall(els.endpointSelect.value);
});

els.btnTestGuardrail.addEventListener('click', async () => {
  els.endpointSelect.value = '/api/v1/deep-research';
  syncSelectedEndpointMeta();
  await runAutonomousCall('/api/v1/deep-research', {
    topic: 'Policy Firewall verification test (5.00 XLM)',
  });
});

els.receiptsTbody.addEventListener('click', async (e) => {
  const btn = e.target.closest('.btn-replay');
  if (!btn) return;
  btn.disabled = true;
  try {
    const res = await fetch('/demo/test-replay', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        endpoint: btn.dataset.endpoint,
        method: btn.dataset.method,
        txHash: btn.dataset.tx,
        challengeId: btn.dataset.challenge,
      }),
    });
    const data = await res.json();
    if (data.rejected) {
      setBanner(
        `Replay Attack BLOCKED with HTTP ${data.httpStatus} Conflict: ${data.body?.message ?? 'replay_detected'}`,
        'ok',
      );
    } else {
      setBanner(`Unexpected replay response: HTTP ${data.httpStatus}`, 'error');
    }
  } catch (err) {
    setBanner(`Replay test error: ${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    btn.disabled = false;
  }
});

fetchState().catch((err) => {
  setBanner(`Failed to initialize dashboard: ${err instanceof Error ? err.message : String(err)}`, 'error');
});
