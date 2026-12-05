/* Casino Advantage Play Directory v1 — original client logic */
(function () {
  'use strict';

  var cfg = window.CASINO_DIRECTORY_CONFIG || {};
  var staleAfterDays = Number(cfg.staleAfterDays) || 180;
  var reportEndpoint = cfg.reportEndpoint || cfg.reportEndpointProduction || '';
  var reportPublishableKey = cfg.reportPublishableKey || '';
  var reportTimeoutMs = Number(cfg.reportTimeoutMs) > 0 ? Number(cfg.reportTimeoutMs) : 12000;
  var backendEnabled = !!(reportEndpoint && reportPublishableKey);
  var state = {
    data: null,
    filters: { search: '', region: '', category: '', maxMin: null },
    lastReport: null,
    lastFocus: null,
    sending: false,
    requestSeq: 0
  };

  var els = {
    filters: document.getElementById('filters'),
    search: document.getElementById('search'),
    region: document.getElementById('region-filter'),
    category: document.getElementById('category-filter'),
    maxMin: document.getElementById('max-min-bet'),
    clear: document.getElementById('clear-filters'),
    emptyClear: document.getElementById('empty-clear'),
    count: document.getElementById('result-count'),
    grid: document.getElementById('casino-grid'),
    empty: document.getElementById('empty-state'),
    emptyCopy: document.getElementById('empty-copy'),
    emptyFilters: document.getElementById('empty-filters'),
    tierGrid: document.getElementById('tier-grid'),
    leadsCopy: document.getElementById('leads-copy'),
    downloadDirectory: document.getElementById('download-directory'),
    openReport: document.getElementById('open-report'),
    openReport2: document.getElementById('open-report-2'),
    dialog: document.getElementById('report-dialog'),
    closeReport: document.getElementById('close-report'),
    reportForm: document.getElementById('report-form'),
    reportProperty: document.getElementById('report-property'),
    reportField: document.getElementById('report-field'),
    reportOtherWrap: document.getElementById('other-property-wrap'),
    reportOther: document.getElementById('report-other-property'),
    reportObserved: document.getElementById('report-observed'),
    reportEvidence: document.getElementById('report-evidence'),
    reportNotes: document.getElementById('report-notes'),
    reportStatus: document.getElementById('report-status'),
    reportPreview: document.getElementById('report-preview'),
    copyReport: document.getElementById('copy-report'),
    downloadReport: document.getElementById('download-report'),
    emailReport: document.getElementById('email-report'),
    sendReport: document.getElementById('send-report')
  };

  var errors = {
    property: document.getElementById('report-property-error'),
    field: document.getElementById('report-field-error'),
    other: document.getElementById('report-other-property-error'),
    observed: document.getElementById('report-observed-error'),
    evidence: document.getElementById('report-evidence-error'),
    notes: document.getElementById('report-notes-error')
  };

  var errorInputs = {
    property: els.reportProperty,
    field: els.reportField,
    other: els.reportOther,
    observed: els.reportObserved,
    evidence: els.reportEvidence,
    notes: els.reportNotes
  };

  function text(value) {
    return value == null ? '' : String(value);
  }

  function escapeHtml(value) {
    return text(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function regionLabel(id) {
    var region = (state.data.regions || []).find(function (r) { return r.id === id; });
    return region ? region.label : id;
  }

  function categoryLabel(id) {
    var category = (state.data.categories || []).find(function (c) { return c.id === id; });
    return category ? category.label : id;
  }

  function categoryNote(id) {
    return (state.data.category_notes && state.data.category_notes[id]) || '';
  }

  function daysSince(dateString) {
    if (!dateString) return null;
    var then = Date.parse(dateString + 'T00:00:00Z');
    if (!isFinite(then)) return null;
    return Math.floor((Date.now() - then) / 86400000);
  }

  function verificationStatus(property) {
    var v = property.verification || {};
    var age = daysSince(v.last_verified);
    if (age == null) {
      return { key: 'unknown', label: 'Date unknown', detail: 'No source-check date is recorded.' };
    }
    if (age > staleAfterDays) {
      return { key: 'stale', label: 'Stale · ' + v.last_verified, detail: 'Source check is ' + age + ' days old. Re-check before relying on it.' };
    }
    return { key: 'fresh', label: 'Source checked ' + v.last_verified, detail: 'Official operator page reviewed on ' + v.last_verified + '.' };
  }

  function computeTier(options) {
    var cats = {};
    var hasHighVp = false;
    (options || []).forEach(function (option) {
      (option.categories || []).forEach(function (cat) { cats[cat] = true; });
      if (option.categories && option.categories.indexOf('video-poker-99') !== -1 &&
          typeof option.rtp_pct === 'number' && option.rtp_pct >= 99.5) {
        hasHighVp = true;
      }
    });
    var count = Object.keys(cats).length;
    if (count >= 2 || hasHighVp) {
      return { id: 'best', label: 'Best', reason: count >= 2 ? 'Meets Best: ' + count + ' distinct advantage-play categories.' : 'Meets Best: operator-published Video Poker payback of 99.5% or higher.' };
    }
    if (count === 1) {
      return { id: 'better', label: 'Better', reason: 'Meets Better: one verified advantage-play category (' + categoryLabel(Object.keys(cats)[0]) + ').' };
    }
    if ((options || []).length > 0) {
      return { id: 'good', label: 'Good', reason: 'Meets Good: at least one verified playable option.' };
    }
    return null;
  }

  function optionMatches(option, categoryId) {
    return !categoryId || (option.categories || []).indexOf(categoryId) !== -1;
  }

  function filteredProperties() {
    var q = state.filters.search.toLowerCase().trim();
    var max = state.filters.maxMin;
    var region = state.filters.region;
    var category = state.filters.category;

    return (state.data.properties || []).map(function (property) {
      if (region && property.region_id !== region) return null;

      var displayOptions = (property.options || []).filter(function (option) {
        if (category && !optionMatches(option, category)) return false;
        if (max !== null && (typeof option.min_bet_usd !== 'number' || option.min_bet_usd > max)) return false;
        return true;
      });

      if (category && displayOptions.length === 0) return null;
      if (max !== null && displayOptions.length === 0) return null;

      if (q) {
        var haystack = [
          property.name,
          property.city,
          property.state,
          regionLabel(property.region_id)
        ].concat((property.options || []).map(function (option) {
          return option.game + ' ' + (option.rules || '');
        })).join(' ').toLowerCase();
        if (haystack.indexOf(q) === -1) return null;
      }

      return { property: property, options: displayOptions };
    }).filter(Boolean);
  }

  function optionHtml(option) {
    var cats = (option.categories || []).map(function (cat) {
      return '<span class="cat">' + escapeHtml(categoryLabel(cat)) + '</span>';
    }).join('');
    var min = typeof option.min_bet_usd === 'number'
      ? '<span class="option-min">$' + escapeHtml(option.min_bet_usd) + ' min</span>'
      : '<span class="option-min unknown">Min not published</span>';
    var evidence = option.evidence_url
      ? '<details><summary>Option evidence</summary><p><code>' + escapeHtml(option.evidence_url) + '</code></p></details>'
      : '';
    return '<li class="option">' +
      '<div class="option-head"><span class="option-game">' + escapeHtml(option.game) + '</span>' + min + '</div>' +
      (cats ? '<div class="option-cats">' + cats + '</div>' : '') +
      '<p>' + escapeHtml(option.rules || '') + '</p>' +
      evidence +
      '</li>';
  }

  function evidenceHtml(property) {
    var evidence = (property.verification && property.verification.evidence) || [];
    if (!evidence.length) {
      return '<p>No evidence URL is recorded. Treat this record as unknown.</p>';
    }
    return '<ul>' + evidence.map(function (item) {
      return '<li><strong>' + escapeHtml(item.label || 'Official operator page') + '</strong> · checked ' +
        escapeHtml(item.checked || 'unknown') + '<br><code>' + escapeHtml(item.url) + '</code></li>';
    }).join('') + '</ul>';
  }

  function cardHtml(property, options) {
    var tier = computeTier(property.options || []);
    var status = verificationStatus(property);
    var tierBadge = tier
      ? '<span class="badge ' + tier.id + '">' + tier.label + '</span>'
      : '<span class="badge">Unrated</span>';
    var statusBadge = '<span class="badge ' + status.key + '">' + escapeHtml(status.label) + '</span>';
    var optionsHtml = options.length
      ? '<ul class="options">' + options.map(optionHtml).join('') + '</ul>'
      : '<p class="meta">No option matches the active filters.</p>';
    var tierWhy = tier
      ? '<details class="tier-why"><summary>Why this tier?</summary><p>' + escapeHtml(tier.reason) + '</p></details>'
      : '';

    return '<article class="card" data-property-id="' + escapeHtml(property.id) + '">' +
      '<div class="card-top">' +
        '<div>' +
          '<h2>' + escapeHtml(property.name) + '</h2>' +
          '<p class="meta">' + escapeHtml([property.city, property.state].filter(Boolean).join(', ')) + ' · ' + escapeHtml(regionLabel(property.region_id)) + '</p>' +
        '</div>' +
        '<div class="badges">' +
          '<span class="badge region">' + escapeHtml(regionLabel(property.region_id)) + '</span>' +
          tierBadge + statusBadge +
        '</div>' +
      '</div>' +
      '<div class="verify-line"><span class="dot ' + status.key + '"></span><span>' + escapeHtml(status.detail) + '</span></div>' +
      optionsHtml +
      '<details class="evidence"><summary>Evidence and verification method</summary>' +
        '<p>' + escapeHtml((property.verification && property.verification.method) || 'No verification method recorded.') + '</p>' +
        evidenceHtml(property) +
      '</details>' +
      tierWhy +
      '<div class="card-actions"><button class="btn small" type="button" data-report-property="' + escapeHtml(property.id) + '">Report a change</button></div>' +
    '</article>';
  }

  function activeFilterSummary() {
    var parts = [];
    if (state.filters.region) parts.push('Region: ' + regionLabel(state.filters.region));
    if (state.filters.category) parts.push('Category: ' + categoryLabel(state.filters.category));
    if (state.filters.maxMin !== null) parts.push('Max minimum: $' + state.filters.maxMin);
    if (state.filters.search) parts.push('Search: “' + state.filters.search + '”');
    return parts.join(' · ');
  }

  function render() {
    if (!state.data) return;
    var rows = filteredProperties();
    var optionCount = rows.reduce(function (sum, row) { return sum + row.options.length; }, 0);
    els.count.textContent = rows.length + (rows.length === 1 ? ' property' : ' properties') +
      ' · ' + optionCount + (optionCount === 1 ? ' playable option' : ' playable options');

    if (rows.length === 0) {
      els.grid.innerHTML = '';
      els.empty.hidden = false;
      var summary = activeFilterSummary();
      els.emptyFilters.textContent = summary ? 'Active filters — ' + summary : '';
      var note = state.filters.category ? categoryNote(state.filters.category) : '';
      els.emptyCopy.textContent = note || 'Try a different region or category, raise the maximum minimum bet, or clear the filters.';
      return;
    }

    els.empty.hidden = true;
    els.grid.innerHTML = rows.map(function (row) { return cardHtml(row.property, row.options); }).join('');
  }

  function populateFilters() {
    var regions = state.data.regions || [];
    var categories = state.data.categories || [];
    var properties = state.data.properties || [];

    els.region.innerHTML = '<option value="">All five regions</option>' + regions.map(function (region) {
      return '<option value="' + escapeHtml(region.id) + '">' + escapeHtml(region.label) + '</option>';
    }).join('');

    els.category.innerHTML = '<option value="">All categories</option>' + categories.map(function (category) {
      return '<option value="' + escapeHtml(category.id) + '">' + escapeHtml(category.label) + '</option>';
    }).join('');

    els.reportProperty.innerHTML = '<option value="">Select a property</option>' + properties.map(function (property) {
      return '<option value="' + escapeHtml(property.id) + '">' + escapeHtml(property.name) + ' — ' + escapeHtml(regionLabel(property.region_id)) + '</option>';
    }).join('') + '<option value="__other__">Other / not listed</option>';

    if (els.tierGrid) {
      els.tierGrid.innerHTML = (state.data.tiers || []).map(function (tier) {
        return '<div class="tier-card tier-' + escapeHtml(tier.id) + '"><h3>' + escapeHtml(tier.label) + '</h3><p>' + escapeHtml(tier.criteria) + '</p></div>';
      }).join('');
    }

    if (els.leadsCopy && state.data.lead_policy) {
      els.leadsCopy.textContent = state.data.lead_policy;
    }
  }

  function setFiltersFromControls() {
    state.filters.search = els.search.value || '';
    state.filters.region = els.region.value || '';
    state.filters.category = els.category.value || '';
    var raw = els.maxMin.value.trim();
    if (raw === '') {
      state.filters.maxMin = null;
    } else {
      var n = Number(raw);
      state.filters.maxMin = isFinite(n) && n >= 0 ? n : null;
    }
  }

  function clearFilters() {
    els.search.value = '';
    els.region.value = '';
    els.category.value = '';
    els.maxMin.value = '';
    setFiltersFromControls();
    render();
    els.search.focus();
  }

  function openReport(propertyId) {
    state.lastFocus = document.activeElement;
    // Any response still in flight belongs to a previous dialog session.
    state.requestSeq += 1;
    state.sending = false;
    els.reportStatus.textContent = '';
    els.reportStatus.className = 'report-status';
    els.reportPreview.hidden = true;
    els.reportPreview.textContent = '';
    els.copyReport.disabled = true;
    els.downloadReport.disabled = true;
    if (els.sendReport) els.sendReport.disabled = false;
    state.lastReport = null;
    clearErrors();

    if (propertyId && els.reportProperty.querySelector('option[value="' + propertyId + '"]')) {
      els.reportProperty.value = propertyId;
      els.reportOtherWrap.hidden = true;
    } else {
      els.reportProperty.value = '';
      els.reportOtherWrap.hidden = true;
    }

    if (typeof els.dialog.showModal === 'function') {
      els.dialog.showModal();
    } else {
      els.dialog.setAttribute('open', '');
    }
    els.reportProperty.focus();
  }

  function closeReport() {
    // Invalidate any pending submission so a late response cannot repaint
    // the dialog after it has been closed or reopened.
    state.requestSeq += 1;
    state.sending = false;
    if (typeof els.dialog.close === 'function') {
      els.dialog.close();
    } else {
      els.dialog.removeAttribute('open');
    }
    if (state.lastFocus && typeof state.lastFocus.focus === 'function') {
      state.lastFocus.focus();
    }
  }

  function clearErrors() {
    Object.keys(errors).forEach(function (key) {
      if (!errors[key]) return;
      errors[key].textContent = '';
      var input = errorInputs[key];
      if (input) input.removeAttribute('aria-invalid');
    });
  }

  function setError(key, message) {
    if (!errors[key]) return;
    errors[key].textContent = message;
    var input = errorInputs[key];
    if (input) input.setAttribute('aria-invalid', 'true');
  }

  function validateReport() {
    clearErrors();
    var firstInvalid = null;
    var propertyValue = els.reportProperty.value;
    var isOther = propertyValue === '__other__';
    var otherName = els.reportOther.value.trim();
    var field = els.reportField.value;
    var observed = els.reportObserved.value.trim();
    var evidence = els.reportEvidence.value.trim();
    var notes = els.reportNotes.value.trim();

    if (!propertyValue) {
      setError('property', 'Choose a property or choose Other / not listed.');
      firstInvalid = firstInvalid || els.reportProperty;
    }
    if (isOther && !otherName) {
      setError('other', 'Enter the property name.');
      firstInvalid = firstInvalid || els.reportOther;
    } else if (isOther && otherName.length > 120) {
      setError('other', 'Keep the property name to 120 characters or fewer.');
      firstInvalid = firstInvalid || els.reportOther;
    }
    if (!field) {
      setError('field', 'Choose what changed.');
      firstInvalid = firstInvalid || els.reportField;
    }
    if (observed.length < 3) {
      setError('observed', 'Describe what you observed in at least 3 characters.');
      firstInvalid = firstInvalid || els.reportObserved;
    } else if (observed.length > 1000) {
      setError('observed', 'Keep the observation to 1000 characters or fewer.');
      firstInvalid = firstInvalid || els.reportObserved;
    }
    if (evidence.length > 500) {
      setError('evidence', 'Keep the evidence URL to 500 characters or fewer.');
      firstInvalid = firstInvalid || els.reportEvidence;
    } else if (evidence && !new RegExp('^https?://', 'i').test(evidence)) {
      setError('evidence', 'Evidence URL must start with http or https.');
      firstInvalid = firstInvalid || els.reportEvidence;
    }
    if (notes.length > 500) {
      setError('notes', 'Keep notes to 500 characters or fewer.');
      firstInvalid = firstInvalid || els.reportNotes;
    }

    if (firstInvalid) {
      firstInvalid.focus();
      return null;
    }

    var property = null;
    if (isOther) {
      property = { id: null, name: otherName, region_id: null, region_label: null };
    } else {
      var found = (state.data.properties || []).find(function (p) { return p.id === propertyValue; });
      property = found
        ? { id: found.id, name: found.name, region_id: found.region_id, region_label: regionLabel(found.region_id) }
        : { id: null, name: propertyValue, region_id: null, region_label: null };
    }

    if (property.id && String(property.id).length > 100) {
      setError('property', 'The selected property identifier is too long.');
      els.reportProperty.focus();
      return null;
    }
    if (property.name && property.name.length > 120) {
      setError('property', 'Keep the property name to 120 characters or fewer.');
      els.reportProperty.focus();
      return null;
    }

    return {
      report_schema: 'casino-directory-report/1.0',
      generated_at: new Date().toISOString(),
      directory_schema_version: state.data.schema_version,
      submitted: false,
      backend: null,
      property: property,
      field: field,
      observed: observed,
      evidence_url: evidence || null,
      notes: notes || null,
      reporter_contact: null,
      disclaimer: 'Unverified reader report. Not submitted. Confirm current floor conditions on-site.'
    };
  }

  function showLocalReport(report) {
    state.lastReport = report;
    els.reportPreview.textContent = JSON.stringify(report, null, 2);
    els.reportPreview.hidden = false;
    els.copyReport.disabled = false;
    els.downloadReport.disabled = false;
    if (els.emailReport && cfg.reportEmail) els.emailReport.disabled = false;
  }

  function generateReport(event) {
    event.preventDefault();
    var report = validateReport();
    if (!report) return;
    showLocalReport(report);
    els.reportStatus.textContent = 'Local report generated. Nothing has been sent.';
    els.reportStatus.className = 'report-status ok';
    els.reportPreview.focus();
  }

  function copyText(value) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(value).then(function () { return true; }).catch(function () { return false; });
    }
    return Promise.resolve(false);
  }

  function copyReport() {
    if (!state.lastReport) return;
    copyText(JSON.stringify(state.lastReport, null, 2)).then(function (ok) {
      if (ok) {
        els.reportStatus.textContent = 'Copied to clipboard. Nothing has been sent.';
        els.reportStatus.className = 'report-status ok';
        return;
      }
      var selection = window.getSelection();
      var range = document.createRange();
      range.selectNodeContents(els.reportPreview);
      selection.removeAllRanges();
      selection.addRange(range);
      els.reportStatus.textContent = 'Clipboard access is unavailable. The JSON is selected; copy it manually.';
      els.reportStatus.className = 'report-status warn';
    });
  }

  function downloadReport() {
    if (!state.lastReport) return;
    var blob = new Blob([JSON.stringify(state.lastReport, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'casino-directory-report-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    els.reportStatus.textContent = 'Downloaded locally. Nothing has been sent.';
    els.reportStatus.className = 'report-status ok';
  }

  function buildMailto(report) {
    var to = cfg.reportEmail || 'contact@iamthecasino.com';
    var propertyName = report.property && report.property.name ? report.property.name : 'Unlisted property';
    var subject = 'Casino directory report: ' + propertyName;
    var lines = [
      'Casino Advantage Play Directory \u2014 reader report',
      '',
      'Property: ' + propertyName,
      'Field: ' + report.field,
      'Observed: ' + report.observed,
      'Evidence URL: ' + (report.evidence_url || 'none'),
      'Notes: ' + (report.notes || 'none'),
      'Generated: ' + report.generated_at,
      'Submitted: false \u2014 this is a manual email fallback. Nothing was sent automatically.',
      '',
      'JSON:',
      JSON.stringify(report, null, 2)
    ];
    var body = lines.join('\n');
    return 'mailto:' + to + '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  function emailReport(event) {
    if (event) event.preventDefault();
    var report = validateReport();
    if (!report) return;
    state.lastReport = report;
    els.reportPreview.textContent = JSON.stringify(report, null, 2);
    els.reportPreview.hidden = false;
    els.copyReport.disabled = false;
    els.downloadReport.disabled = false;
    if (els.emailReport) els.emailReport.disabled = false;
    var url = buildMailto(report);
    if (els.emailReport) els.emailReport.setAttribute('data-mailto', url);
    els.reportStatus.textContent = 'Opening your email app with the report. Nothing is sent from this page.';
    els.reportStatus.className = 'report-status ok';
    window.location.href = url;
  }

  function backendPayload(report) {
    // Minimal contract payload. No account, contact, schema, or disclaimer.
    return {
      property_id: report.property && report.property.id ? String(report.property.id) : null,
      property_name: report.property && report.property.name ? report.property.name : '',
      field: report.field,
      observed: report.observed,
      evidence_url: report.evidence_url || null,
      notes: report.notes || null
    };
  }

  function sendReport(event) {
    if (event) event.preventDefault();
    if (state.sending) return;

    // Rebuild from the current controls; never post a stale preview.
    var report = validateReport();
    if (!report) return;
    showLocalReport(report);

    if (!backendEnabled) {
      els.reportStatus.textContent = 'No backend is configured. The local JSON is still available.';
      els.reportStatus.className = 'report-status warn';
      return;
    }

    var seq = state.requestSeq;
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    state.sending = true;
    els.sendReport.disabled = true;
    els.reportStatus.textContent = 'Sending to the configured backend…';
    els.reportStatus.className = 'report-status';

    if (controller) {
      timer = setTimeout(function () { controller.abort(); }, reportTimeoutMs);
    }

    fetch(reportEndpoint, {
      method: cfg.reportMethod || 'POST',
      headers: {
        'Content-Type': 'application/json',
        'apikey': reportPublishableKey
      },
      body: JSON.stringify({ report: backendPayload(report) }),
      signal: controller ? controller.signal : undefined
    }).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    }).then(function (value) {
      // Success is only the exact JSON boolean true.
      if (value !== true) throw new Error('Unexpected response');
      if (timer) clearTimeout(timer);
      if (seq !== state.requestSeq) return;
      state.sending = false;
      els.sendReport.disabled = true;
      report.submitted = true;
      report.backend = 'configured';
      report.disclaimer = 'Unverified reader report. Submitted to the configured directory backend.';
      showLocalReport(report);
      els.reportStatus.textContent = 'Submitted. Thank you — the local copy is still yours to keep.';
      els.reportStatus.className = 'report-status ok';
    }).catch(function () {
      if (timer) clearTimeout(timer);
      if (seq !== state.requestSeq) return;
      state.sending = false;
      els.sendReport.disabled = false;
      els.reportStatus.textContent = 'Could not confirm submission. The report may have been received. Copy, download, or email it instead.';
      els.reportStatus.className = 'report-status warn';
    });
  }

  function downloadDirectory() {
    if (!state.data) return;
    var blob = new Blob([JSON.stringify(state.data, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'casinos.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function bind() {
    els.filters.addEventListener('submit', function (event) { event.preventDefault(); });
    els.search.addEventListener('input', function () { setFiltersFromControls(); render(); });
    els.region.addEventListener('change', function () { setFiltersFromControls(); render(); });
    els.category.addEventListener('change', function () { setFiltersFromControls(); render(); });
    els.maxMin.addEventListener('input', function () { setFiltersFromControls(); render(); });
    els.clear.addEventListener('click', clearFilters);
    els.emptyClear.addEventListener('click', clearFilters);
    els.openReport.addEventListener('click', function () { openReport(null); });
    els.openReport2.addEventListener('click', function () { openReport(null); });
    els.closeReport.addEventListener('click', closeReport);
    els.reportForm.addEventListener('submit', generateReport);
    els.copyReport.addEventListener('click', copyReport);
    els.downloadReport.addEventListener('click', downloadReport);
    if (els.emailReport) els.emailReport.addEventListener('click', emailReport);
    els.sendReport.addEventListener('click', sendReport);
    els.downloadDirectory.addEventListener('click', downloadDirectory);

    els.reportProperty.addEventListener('change', function () {
      els.reportOtherWrap.hidden = els.reportProperty.value !== '__other__';
      if (els.reportProperty.value === '__other__') {
        els.reportOther.focus();
      }
    });

    els.grid.addEventListener('click', function (event) {
      var button = event.target.closest('[data-report-property]');
      if (button) openReport(button.getAttribute('data-report-property'));
    });

    els.dialog.addEventListener('click', function (event) {
      if (event.target === els.dialog) closeReport();
    });

    els.dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      closeReport();
    });

    if (backendEnabled) {
      els.sendReport.hidden = false;
    } else {
      els.sendReport.hidden = true;
    }
    if (els.emailReport) {
      if (cfg.reportEmail) {
        els.emailReport.disabled = false;
      } else {
        els.emailReport.hidden = true;
      }
    }
  }

  function init() {
    bind();
    fetch(cfg.dataUrl || '/data/casinos.json', { cache: 'no-store' })
      .then(function (response) {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.json();
      })
      .then(function (data) {
        state.data = data;
        populateFilters();
        setFiltersFromControls();
        render();
      })
      .catch(function () {
        els.count.textContent = 'Directory unavailable';
        els.empty.hidden = false;
        els.emptyCopy.textContent = 'The directory data could not be loaded. Check the connection and try again.';
        els.grid.innerHTML = '';
      });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
