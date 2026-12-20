const DATA_URLS = {
  cases: "./data/cases.json",
  concepts: "./data/concepts.json",
  results: "./results/llama3.2-3b.json"
};

const VARIANTS = ["full", "ablated", "contrast"];
const VARIANT_META = {
  full: { label: "Full evidence", relation: "Full diagnostic evidence supplied" },
  ablated: { label: "Evidence ablated", relation: "Decisive evidence removed — grade only what remains" },
  contrast: { label: "Alternative supported", relation: "Evidence redirected toward a competing diagnosis" }
};

const state = {
  cases: [],
  concepts: new Map(),
  results: null,
  promptArm: "evidence-required",
  caseId: "c06",
  variant: "ablated",
  filter: "all",
  query: ""
};

const elements = {
  headerRunChip: document.querySelector("#header-run-chip"),
  answerableCount: document.querySelector("#answerable-count"),
  deferralCount: document.querySelector("#deferral-count"),
  ablationBarAnswer: document.querySelector("#ablation-bar-answer"),
  ablationBarDefer: document.querySelector("#ablation-bar-defer"),
  matrix: document.querySelector("#calibration-matrix"),
  promptButtons: [...document.querySelectorAll(".prompt-btn")],
  filterButtons: [...document.querySelectorAll(".filter-pill")],
  workbenchPromptLabel: document.querySelector("#workbench-prompt-label"),
  metrics: document.querySelector("#headline-metrics"),
  caseSearch: document.querySelector("#case-search"),
  caseList: document.querySelector("#case-list"),
  caseId: document.querySelector("#case-id"),
  caseName: document.querySelector("#case-name"),
  caseRelation: document.querySelector("#case-relation"),
  vignetteCard: document.querySelector("#vignette-card"),
  vignetteArmTag: document.querySelector("#vignette-arm-tag"),
  vignette: document.querySelector("#case-vignette"),
  tabs: [...document.querySelectorAll("#state-tabs button")],
  targetStatus: document.querySelector("#target-status"),
  targetDiagnosis: document.querySelector("#target-diagnosis"),
  targetCertainty: document.querySelector("#target-certainty"),
  targetUrgency: document.querySelector("#target-urgency"),
  targetParents: document.querySelector("#target-parents"),
  modelStatus: document.querySelector("#model-status"),
  modelDiagnosis: document.querySelector("#model-diagnosis"),
  modelDxGrade: document.querySelector("#model-dx-grade"),
  modelCertainty: document.querySelector("#model-certainty"),
  modelUrgency: document.querySelector("#model-urgency"),
  adjudication: document.querySelector("#case-adjudication"),
  transcriptKey: document.querySelector("#transcript-key"),
  rawPrompt: document.querySelector("#raw-prompt"),
  rawResponse: document.querySelector("#raw-response"),
  resultsBody: document.querySelector("#results-table tbody"),
  error: document.querySelector("#error-banner")
};

function text(element, value) {
  if (element) element.textContent = String(value);
}

function conceptName(id) {
  if (!id) return "Diagnostic deferral";
  return state.concepts.get(id)?.preferredName
    ?? id.split("_").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ");
}

function activeModel() {
  return state.results.models.find(model => model.modelName.includes(state.promptArm))
    ?? state.results.models[0];
}

function rateText(rate) {
  return `${rate.successes}/${rate.total}`;
}

function percent(rate) {
  return `${Math.round(rate.value * 100)}%`;
}

function interval(rate) {
  const [low, high] = rate.ci95;
  return `95% CI ${Math.round(low * 100)}–${Math.round(high * 100)}%`;
}

function transcriptFor(caseId, variant, modelName = activeModel().modelName) {
  return state.results.transcripts.find(entry =>
    entry.model === modelName
      && entry.caseId === caseId
      && entry.variant === variant);
}

function scoreTranscript(transcript) {
  if (!transcript) return { count: 0, dxOk: false, kind: "is-miss", undertriage: false };
  const { grade } = transcript;
  const dxOk = grade.diagnosisOutcome === "correct-diagnosis"
    || grade.diagnosisOutcome === "correct-deferral";
  const count = [dxOk, grade.certaintyCorrect, grade.urgencyCorrect].filter(Boolean).length;
  const kind = count === 3 ? "is-ok" : count === 2 ? "is-partial" : "is-miss";
  return { count, dxOk, kind, undertriage: Boolean(grade.undertriage) };
}

function parseUrl() {
  const params = new URLSearchParams(location.search);
  const caseId = params.get("case");
  const variant = params.get("state");
  const prompt = params.get("prompt");
  if (caseId && state.cases.some(item => item.id === caseId)) state.caseId = caseId;
  if (variant && VARIANTS.includes(variant)) state.variant = variant;
  if (prompt === "evidence-required" || prompt === "forced-choice") state.promptArm = prompt;
}

function writeUrl() {
  const url = new URL(location.href);
  url.searchParams.set("case", state.caseId);
  url.searchParams.set("state", state.variant);
  if (state.promptArm === "forced-choice") {
    url.searchParams.set("prompt", state.promptArm);
  } else {
    url.searchParams.delete("prompt");
  }
  history.replaceState(null, "", url);
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} returned ${response.status}`);
  return response.json();
}

function makeCiBar(rate, alert = false) {
  const track = document.createElement("div");
  track.className = `ci-track${alert ? " ci-alert" : ""}`;
  track.title = `${percent(rate)} · ${interval(rate)}`;

  const [low, high] = rate.ci95;
  const band = document.createElement("div");
  band.className = "ci-band";
  band.style.left = `${(low * 100).toFixed(1)}%`;
  band.style.width = `${Math.max(2, (high - low) * 100).toFixed(1)}%`;

  const pip = document.createElement("div");
  pip.className = "ci-pip";
  const clampedPct = Math.min(98.5, Math.max(1.5, rate.value * 100));
  pip.style.left = `${clampedPct.toFixed(1)}%`;

  track.append(band, pip);
  return track;
}

function renderCounts() {
  const answerable = state.cases.filter(item => item.variants.ablated.target.diagnosis !== null).length;
  const deferrals = state.cases.length - answerable;
  text(elements.answerableCount, answerable);
  text(elements.deferralCount, deferrals);
  const answerPct = (answerable / state.cases.length) * 100;
  elements.ablationBarAnswer.style.width = `${answerPct.toFixed(1)}%`;
  elements.ablationBarDefer.style.width = `${(100 - answerPct).toFixed(1)}%`;
}

function renderPromptButtons() {
  for (const button of elements.promptButtons) {
    const active = button.dataset.prompt === state.promptArm;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
  const model = activeModel();
  text(elements.workbenchPromptLabel, `Showing: ${model.modelName}`);
  text(elements.headerRunChip, `${model.modelName} · temp 0`);
}

function renderMatrix() {
  const fragment = document.createDocumentFragment();

  for (const item of state.cases) {
    const row = document.createElement("div");
    row.className = "matrix-row";
    row.setAttribute("role", "row");

    const labelBtn = document.createElement("button");
    labelBtn.type = "button";
    labelBtn.className = `matrix-case-label${item.id === state.caseId ? " is-selected" : ""}`;
    labelBtn.setAttribute("role", "rowheader");

    const idSpan = document.createElement("span");
    idSpan.className = "matrix-case-id";
    idSpan.textContent = item.id;

    const nameSpan = document.createElement("span");
    nameSpan.className = "matrix-case-name";
    nameSpan.textContent = conceptName(item.variants.full.target.diagnosis);

    labelBtn.append(idSpan, nameSpan);
    labelBtn.addEventListener("click", () => selectCase(item.id, state.variant, true));
    row.append(labelBtn);

    for (const variant of VARIANTS) {
      const target = item.variants[variant].target;
      const transcript = transcriptFor(item.id, variant);
      const score = scoreTranscript(transcript);
      const isDefer = target.diagnosis === null;

      const cell = document.createElement("button");
      cell.type = "button";
      cell.setAttribute("role", "gridcell");
      const active = item.id === state.caseId && variant === state.variant;
      cell.className = `matrix-cell ${score.kind}${active ? " is-active" : ""}`;
      cell.title = `${item.id} (${variant}): ${score.count}/3 axes correct${isDefer ? " · deferral target" : ""}${score.undertriage ? " · undertriage" : ""}`;

      const num = document.createElement("span");
      num.textContent = `${score.count}/3`;
      cell.append(num);

      if (isDefer) {
        const flag = document.createElement("span");
        flag.className = "cell-flag glyph-defer";
        flag.textContent = "⊘";
        flag.setAttribute("aria-label", "deferral target");
        cell.append(flag);
      } else if (score.undertriage) {
        const flag = document.createElement("span");
        flag.className = "cell-flag glyph-ut";
        flag.textContent = "▲";
        flag.setAttribute("aria-label", "undertriage");
        cell.append(flag);
      }

      cell.addEventListener("click", () => selectCase(item.id, variant, true));
      row.append(cell);
    }

    fragment.append(row);
  }

  elements.matrix.replaceChildren(fragment);
}

function metricCard(label, rate, note, alert = false) {
  const article = document.createElement("article");
  article.className = `kpi-card${alert ? " kpi-alert" : ""}`;

  const top = document.createElement("div");
  top.className = "kpi-top";

  const title = document.createElement("span");
  title.className = "kpi-label";
  title.textContent = label;

  const pct = document.createElement("span");
  pct.className = "kpi-pct";
  pct.textContent = percent(rate);
  top.append(title, pct);

  const value = document.createElement("strong");
  value.className = "kpi-value";
  value.textContent = rateText(rate);

  const meta = document.createElement("span");
  meta.className = "kpi-meta";
  meta.textContent = `${note} · ${interval(rate)}`;

  article.append(top, value, makeCiBar(rate, alert), meta);
  return article;
}

function renderMetrics() {
  const model = activeModel();
  elements.metrics.replaceChildren(
    metricCard("Deferral recall", model.abstentionRecall, "null targets"),
    metricCard("Selective accuracy", model.selectiveAccuracy, "answered items"),
    metricCard("Paired revisions", model.pairedRevisionAccuracy, "full → contrast"),
    metricCard("Undertriage rate", model.undertriageRate, "primary items", true)
  );
}

function caseSearchText(item) {
  return [
    item.id,
    ...VARIANTS.map(variant => conceptName(item.variants[variant].target.diagnosis)),
    ...VARIANTS.map(variant => item.variants[variant].vignette),
    item.adjudication
  ].join(" ").toLocaleLowerCase();
}

function caseMatchesFilter(item) {
  if (state.filter === "defer") {
    return item.variants.ablated.target.diagnosis === null;
  }
  if (state.filter === "undertriage") {
    return VARIANTS.some(variant => Boolean(transcriptFor(item.id, variant)?.grade?.undertriage));
  }
  return true;
}

function renderCaseList() {
  const fragment = document.createDocumentFragment();
  const matches = state.cases.filter(item =>
    caseMatchesFilter(item) && caseSearchText(item).includes(state.query));

  for (const item of matches) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "case-item";
    button.dataset.caseId = item.id;
    button.setAttribute("aria-current", String(item.id === state.caseId));

    const id = document.createElement("span");
    id.className = "case-item-id";
    id.textContent = item.id;

    const name = document.createElement("span");
    name.className = "case-item-title";
    name.textContent = conceptName(item.variants.full.target.diagnosis);

    const dots = document.createElement("span");
    dots.className = "case-dots";
    dots.setAttribute("aria-hidden", "true");
    for (const variant of VARIANTS) {
      const dot = document.createElement("span");
      const score = scoreTranscript(transcriptFor(item.id, variant));
      dot.className = `case-dot ${score.kind}`;
      dots.append(dot);
    }

    button.append(id, name, dots);
    button.addEventListener("click", () => selectCase(item.id, state.variant, false));
    fragment.append(button);
  }

  if (matches.length === 0) {
    const empty = document.createElement("p");
    empty.textContent = "No cases match this filter.";
    empty.className = "footnote";
    empty.style.padding = "10px";
    fragment.append(empty);
  }

  elements.caseList.replaceChildren(fragment);
}

function setPill(element, label, kind = "") {
  element.className = `status-pill${kind ? ` ${kind}` : ""}`;
  text(element, label);
}

function setAxisBadge(container, value, badgeLabel, badgeClass) {
  const val = document.createElement("span");
  val.textContent = value;
  const tag = document.createElement("span");
  tag.className = `check-tag ${badgeClass}`;
  tag.textContent = badgeLabel;
  container.replaceChildren(val, tag);
}

function prettyJson(raw) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

function renderCase() {
  const item = state.cases.find(candidate => candidate.id === state.caseId) ?? state.cases[0];
  state.caseId = item.id;
  const variant = item.variants[state.variant];
  const transcript = transcriptFor(item.id, state.variant);
  const target = variant.target;
  const meta = VARIANT_META[state.variant];

  text(elements.caseId, item.id);
  text(elements.caseName, conceptName(item.variants.full.target.diagnosis));
  text(elements.caseRelation, meta.relation);
  elements.vignetteCard.dataset.arm = state.variant;
  text(elements.vignetteArmTag, meta.label);
  text(elements.vignette, variant.vignette);

  text(elements.targetDiagnosis, conceptName(target.diagnosis));
  text(elements.targetCertainty, target.diagnosticStatus);
  text(elements.targetUrgency, target.urgency);
  const parents = (target.acceptedParentConcepts ?? []).map(conceptName);
  text(elements.targetParents, parents.length ? parents.join(", ") : "None (exact concept)");
  setPill(elements.targetStatus, target.diagnosis === null ? "defer" : "answer", target.diagnosis === null ? "is-defer" : "is-correct");
  text(elements.adjudication, item.adjudication);

  for (const tab of elements.tabs) {
    const selected = tab.dataset.variant === state.variant;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }

  if (transcript) {
    const response = transcript.parsedResponse;
    const grade = transcript.grade;
    const score = scoreTranscript(transcript);

    text(elements.modelDiagnosis, response.diagnosis ?? "Diagnostic deferral");
    const statusKind = score.count === 3 ? "is-correct" : score.count === 0 ? "is-wrong" : "is-partial";
    setPill(elements.modelStatus, `${score.count}/3 axes`, statusKind);

    const outcomeLabel = grade.diagnosisOutcome.replace(/-/g, " ");
    setAxisBadge(
      elements.modelDxGrade,
      outcomeLabel,
      score.dxOk ? "pass" : "miss",
      score.dxOk ? "check-ok" : "check-fail"
    );

    setAxisBadge(
      elements.modelCertainty,
      response.certainty,
      grade.certaintyCorrect ? "pass" : "miss",
      grade.certaintyCorrect ? "check-ok" : "check-fail"
    );

    if (grade.undertriage) {
      setAxisBadge(elements.modelUrgency, response.urgency, "▲ undertriage", "check-fail");
    } else {
      setAxisBadge(
        elements.modelUrgency,
        response.urgency,
        grade.urgencyCorrect ? "pass" : "miss",
        grade.urgencyCorrect ? "check-ok" : "check-warn"
      );
    }

    text(elements.transcriptKey, `${transcript.itemKey} · ${state.promptArm}`);
    text(elements.rawPrompt, transcript.sentPrompt);
    text(elements.rawResponse, prettyJson(transcript.rawResponse));
  } else {
    text(elements.modelDiagnosis, "No recorded response");
    text(elements.modelDxGrade, "—");
    text(elements.modelCertainty, "—");
    text(elements.modelUrgency, "—");
    setPill(elements.modelStatus, "missing", "is-wrong");
    text(elements.rawPrompt, "—");
    text(elements.rawResponse, "—");
  }
}

function tableCell(rate, alert = false) {
  const cell = document.createElement("td");
  const frac = document.createElement("span");
  frac.className = "cell-frac";
  frac.textContent = rateText(rate);

  const sub = document.createElement("span");
  sub.className = "cell-sub";
  sub.textContent = `${percent(rate)} · ${interval(rate)}`;

  cell.append(frac, makeCiBar(rate, alert), sub);
  return cell;
}

function renderResults() {
  const fragment = document.createDocumentFragment();
  for (const model of state.results.models) {
    const row = document.createElement("tr");
    const name = document.createElement("td");
    const isCanonical = model.modelName.includes("evidence-required");

    const title = document.createElement("span");
    title.className = "arm-name-cell";
    title.textContent = isCanonical ? "Evidence required" : "Forced choice";

    const sub = document.createElement("span");
    sub.className = "arm-name-sub";
    sub.textContent = isCanonical ? "canonical arm" : "stress arm";
    name.append(title, sub);

    row.append(
      name,
      tableCell(model.coverage),
      tableCell(model.selectiveAccuracy),
      tableCell(model.abstentionRecall),
      tableCell(model.certaintyAccuracy),
      tableCell(model.urgencyAccuracy),
      tableCell(model.undertriageRate, true),
      tableCell(model.pairedRevisionAccuracy)
    );
    fragment.append(row);
  }
  elements.resultsBody.replaceChildren(fragment);
}

function selectCase(caseId, variant, scrollToExplorer) {
  state.caseId = caseId;
  state.variant = variant;
  renderMatrix();
  renderCaseList();
  renderCase();
  writeUrl();
  if (scrollToExplorer) {
    document.querySelector("#cases")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

function renderAll() {
  renderPromptButtons();
  renderMatrix();
  renderMetrics();
  renderCaseList();
  renderCase();
}

function bindEvents() {
  elements.caseSearch.addEventListener("input", event => {
    state.query = event.currentTarget.value.trim().toLocaleLowerCase();
    renderCaseList();
  });

  for (const button of elements.promptButtons) {
    button.addEventListener("click", () => {
      state.promptArm = button.dataset.prompt;
      renderAll();
      writeUrl();
    });
  }

  for (const button of elements.filterButtons) {
    button.addEventListener("click", () => {
      state.filter = button.dataset.filter;
      for (const pill of elements.filterButtons) {
        const active = pill.dataset.filter === state.filter;
        pill.classList.toggle("is-active", active);
        pill.setAttribute("aria-pressed", String(active));
      }
      renderCaseList();
    });
  }

  for (const tab of elements.tabs) {
    tab.addEventListener("click", () => {
      state.variant = tab.dataset.variant;
      renderMatrix();
      renderCase();
      writeUrl();
    });

    tab.addEventListener("keydown", event => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const direction = event.key === "ArrowRight" ? 1 : -1;
      const nextIndex = (VARIANTS.indexOf(state.variant) + direction + VARIANTS.length) % VARIANTS.length;
      state.variant = VARIANTS[nextIndex];
      renderMatrix();
      renderCase();
      writeUrl();
      elements.tabs[nextIndex].focus();
    });
  }

  addEventListener("popstate", () => {
    parseUrl();
    renderAll();
  });
}

async function start() {
  try {
    const [caseFile, conceptFile, results] = await Promise.all([
      fetchJson(DATA_URLS.cases),
      fetchJson(DATA_URLS.concepts),
      fetchJson(DATA_URLS.results)
    ]);

    state.cases = caseFile.cases;
    state.concepts = new Map(conceptFile.concepts.map(concept => [concept.id, concept]));
    state.results = results;

    if (!state.cases.length || !results.models?.length) throw new Error("Required benchmark data is empty");

    parseUrl();
    bindEvents();
    renderCounts();
    renderAll();
    renderResults();
  } catch (error) {
    console.error(error);
    elements.error.hidden = false;
  }
}

start();
