const apiBaseInput = document.getElementById("apiBase");
const namespaceInput = document.getElementById("namespace");
const refreshNowBtn = document.getElementById("refreshNow");
const deploymentTree = document.getElementById("deploymentTree");
const connectionState = document.getElementById("connectionState");
const lastUpdated = document.getElementById("lastUpdated");

let pollTimer = null;
const expandedDeployments = new Set();
let latestDeployments = [];
let latestPods = [];

function getNamespace() {
  return namespaceInput.value.trim() || "default";
}

function normalizeApiBase(rawBase) {
  const trimmed = (rawBase || "").trim().replace(/\/$/, "");
  if (!trimmed) return "";
  if (trimmed === "chaos-controller") return "/chaos-controller";
  if (trimmed.startsWith("/")) return trimmed;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `${window.location.protocol}//${trimmed}`;
}

function resolveDefaultApiBase() {
  const queryBase = new URLSearchParams(window.location.search).get("apiBase");
  const chosenBase = apiBaseInput.value.trim() || queryBase || "/chaos-controller";
  const normalized = normalizeApiBase(chosenBase);
  apiBaseInput.value = normalized;
  return normalized;
}

function getApiBase() {
  return normalizeApiBase(apiBaseInput.value) || resolveDefaultApiBase();
}

function apiUrl(path) {
  return `${getApiBase()}${path}`;
}

function containerStateClass(state) {
  const s = (state || "unknown").toLowerCase();
  if (s === "running") return "container-running";
  if (s === "waiting") return "container-waiting";
  if (s === "terminated") return "container-terminated";
  return "container-unknown";
}

function renderContainerStatuses(containerStatuses) {
  if (!Array.isArray(containerStatuses) || containerStatuses.length === 0) {
    return '<span class="container-chip container-unknown">No container status reported</span>';
  }

  return containerStatuses.map((status) => {
    const name = escapeHtml(status.name || "container");
    const reason = escapeHtml(status.reason || status.state || "Unknown");
    const runtime = runtimeFromTimes(status.started_at, status.finished_at);
    return `<span class="container-chip ${containerStateClass(status.state)}">${name}: ${reason} | ${runtime}</span>`;
  }).join("");
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function setConnection(ok, message) {
  connectionState.className = `pill ${ok ? "ok" : "err"}`;
  connectionState.textContent = message;
}

function labelsMatchSelector(podLabels, selector) {
  const labelMap = podLabels || {};
  const selectorMap = selector || {};
  const keys = Object.keys(selectorMap);
  if (keys.length === 0) return false;
  return keys.every((key) => labelMap[key] === selectorMap[key]);
}

function groupPodsByDeployment(deployments, pods) {
  return deployments.map((deployment) => {
    const deploymentPods = (pods || []).filter(
      (pod) =>
        pod.namespace === deployment.namespace &&
        labelsMatchSelector(pod.labels, deployment.selector)
    );

    return {
      ...deployment,
      pods: deploymentPods,
    };
  }).sort((a, b) => {
    const aName = (a.name || "").toLowerCase();
    const bName = (b.name || "").toLowerCase();
    if (aName === "chaos-controller-frontend" && bName !== "chaos-controller-frontend") return -1;
    if (bName === "chaos-controller-frontend" && aName !== "chaos-controller-frontend") return 1;
    return aName.localeCompare(bName);
  });
}

function getDemoAppUrl() {
  const override = new URLSearchParams(window.location.search).get("demoAppUrl");
  if (override) return override;
  return `${window.location.protocol}//${window.location.hostname}:30001`;
}

function getDeploymentDescription(deploymentName) {
  const name = String(deploymentName || "").toLowerCase();
  if (name === "chaos-controller-frontend") {
    return "Web dashboard that provides live visibility and action controls.";
  }
  if (name === "chaos-controller") {
    return "Cluster control API that executes pod and deployment operations.";
  }
  if (name === "demo-app") {
    return "Sample workload used to test traffic paths and failure handling.";
  }
  if (name.includes("frontend")) {
    return "User-facing component serving interface and interaction workflows.";
  }
  if (name.includes("controller")) {
    return "Orchestration component coordinating operational commands.";
  }
  return "Managed application deployment monitored by this console.";
}

function toMillis(isoTime) {
  if (!isoTime) return null;
  const ms = Date.parse(isoTime);
  return Number.isNaN(ms) ? null : ms;
}

function formatDuration(totalSeconds) {
  if (totalSeconds == null || totalSeconds < 0) return "n/a";
  const s = Math.floor(totalSeconds);
  const days = Math.floor(s / 86400);
  const hours = Math.floor((s % 86400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;

  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function runtimeFromTimes(startIso, endIso = null) {
  const startMs = toMillis(startIso);
  if (startMs == null) return "n/a";
  const endMs = toMillis(endIso) ?? Date.now();
  return formatDuration((endMs - startMs) / 1000);
}

async function requestJson(path, options = {}) {
  const response = await fetch(apiUrl(path), {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const text = await response.text();
  let data = null;

  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }

  if (!response.ok) {
    const message = data && data.error ? data.error : response.statusText;
    throw new Error(`${response.status}: ${message}`);
  }

  return data;
}

function renderTree(deployments, pods) {
  if (!Array.isArray(deployments) || deployments.length === 0) {
    deploymentTree.innerHTML = '<div class="empty">No deployments found for this namespace.</div>';
    return;
  }

  const grouped = groupPodsByDeployment(deployments, pods);

  deploymentTree.innerHTML = grouped
    .map((deployment) => {
      const safeName = escapeHtml(deployment.name);
      const safeDescription = escapeHtml(getDeploymentDescription(deployment.name));
      const safeNamespace = escapeHtml(deployment.namespace || getNamespace());
      const deploymentKey = `${safeNamespace}/${safeName}`;
      const isCollapsed = !expandedDeployments.has(deploymentKey);
      const desired = Number(deployment.desired_replicas || 0);
      const ready = Number(deployment.ready_replicas || 0);
      const available = Number(deployment.available_replicas || 0);

      const podBoxes = deployment.pods.length
        ? deployment.pods
            .map((pod) => {
              const rawPodName = String(pod.name || "");
              const podName = escapeHtml(pod.name);
              const podNode = escapeHtml(pod.node || "-");
              const containerStatuses = Array.isArray(pod.container_statuses) ? pod.container_statuses : [];
              const containerSummary = renderContainerStatuses(containerStatuses);
              const isDemoAppPod = rawPodName.toLowerCase().includes("demo-app");
              const podNameView = isDemoAppPod
                ? `<button class="pod-link" data-action="open-demo-app">${podName}</button>`
                : podName;

              return `
              <article class="pod-box">
                <div>
                  <div class="pod-name">${podNameView}</div>
                  <div class="pod-meta">
                    <span>Node: ${podNode}</span>
                    <span>Containers: ${containerStatuses.length}</span>
                  </div>
                  <div class="container-status-list">${containerSummary}</div>
                </div>
                <div>
                  <button
                    class="restart"
                    data-action="restart"
                    data-name="${podName}"
                    data-namespace="${safeNamespace}"
                  >Restart</button>
                  <button
                    class="terminate"
                    data-action="terminate"
                    data-name="${podName}"
                    data-namespace="${safeNamespace}"
                  >Terminate</button>
                </div>
              </article>
            `;
            })
            .join("")
        : '<div class="empty">No replica pods currently matched for this deployment.</div>';

      return `
      <article
        class="deployment-box ${isCollapsed ? "is-collapsed" : ""}"
        data-deployment-key="${deploymentKey}"
      >
        <div
          class="deployment-header"
        >
          <button
            class="collapse-arrow"
            data-action="toggle-collapse"
            data-key="${deploymentKey}"
            aria-label="${isCollapsed ? "Expand deployment" : "Collapse deployment"}"
            aria-expanded="${isCollapsed ? "false" : "true"}"
          >
            <span class="arrow-glyph">▶</span>
          </button>
          <div class="deployment-main">
            <div class="deployment-name">${safeName}</div>
            <div class="deployment-description">${safeDescription}</div>
            <div class="deployment-meta">
              <span>Namespace: ${safeNamespace}</span>
              <span>Replicas: ${ready}/${desired}</span>
              <span>Available: ${available}</span>
              <span>Pods matched: ${deployment.pods.length}</span>
            </div>
          </div>
          <div class="deployment-actions">
            <button
              class="scale-down"
              data-action="scale-down"
              data-name="${safeName}"
              data-namespace="${safeNamespace}"
            >Scale Down (-1)</button>
            <button
              class="scale-up"
              data-action="scale-up"
              data-name="${safeName}"
              data-namespace="${safeNamespace}"
            >Scale Up (+1)</button>
          </div>
        </div>
        <div class="pod-grid">${podBoxes}</div>
      </article>
    `;
    })
    .join("");
}

async function refreshAll() {
  const namespace = getNamespace();
  const [podsResult, deploymentsResult] = await Promise.allSettled([
    requestJson(`/pods?namespace=${encodeURIComponent(namespace)}`),
    requestJson(`/deployments?namespace=${encodeURIComponent(namespace)}`),
  ]);

  if (podsResult.status === "fulfilled" && deploymentsResult.status === "fulfilled") {
    latestDeployments = deploymentsResult.value;
    latestPods = podsResult.value;
    renderTree(latestDeployments, latestPods);
    setConnection(true, "Connected");
    lastUpdated.textContent = `Last updated: ${new Date().toLocaleTimeString()}`;
  } else {
    const firstError =
      podsResult.status === "rejected" ? podsResult.reason : deploymentsResult.reason;
    setConnection(false, `Error: ${firstError.message}`);
    deploymentTree.innerHTML = `<div class="empty">Failed to fetch resources: ${escapeHtml(firstError.message)}</div>`;
  }
}

async function terminatePod(name, namespace) {
  try {
    await requestJson(`/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
  } catch (error) {
    setConnection(false, `Terminate failed: ${error.message}`);
  } finally {
    await refreshAll();
  }
}

async function restartPod(name, namespace) {
  try {
    await requestJson(`/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}/restart`, {
      method: "POST",
    });
  } catch (error) {
    setConnection(false, `Restart failed: ${error.message}`);
  } finally {
    await refreshAll();
  }
}

async function scaleUpDeployment(name, namespace) {
  try {
    await requestJson(
      `/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}/scale`,
      {
        method: "PATCH",
        body: JSON.stringify({ delta: 1 }),
      }
    );
  } catch (error) {
    setConnection(false, `Scale failed: ${error.message}`);
  } finally {
    await refreshAll();
  }
}

async function scaleDownDeployment(name, namespace) {
  try {
    await requestJson(
      `/namespaces/${encodeURIComponent(namespace)}/deployments/${encodeURIComponent(name)}/scale`,
      {
        method: "PATCH",
        body: JSON.stringify({ delta: -1 }),
      }
    );
  } catch (error) {
    setConnection(false, `Scale down failed: ${error.message}`);
  } finally {
    await refreshAll();
  }
}

deploymentTree.addEventListener("click", (event) => {
  const actionTarget = event.target.closest("[data-action]");
  if (!actionTarget) {
    const deploymentCard = event.target.closest(".deployment-box");
    if (!deploymentCard) return;
    const key = deploymentCard.dataset.deploymentKey;
    if (!key) return;
    if (expandedDeployments.has(key)) {
      expandedDeployments.delete(key);
    } else {
      expandedDeployments.add(key);
    }
    renderTree(latestDeployments, latestPods);
    return;
  }

  const { action, name, namespace } = actionTarget.dataset;

  if (action === "open-demo-app") {
    window.open(getDemoAppUrl(), "_blank", "noopener,noreferrer");
    return;
  }

  if (action === "toggle-collapse") {
    const key = actionTarget.dataset.key;
    if (!key) return;
    if (expandedDeployments.has(key)) {
      expandedDeployments.delete(key);
    } else {
      expandedDeployments.add(key);
    }
    renderTree(latestDeployments, latestPods);
    return;
  }

  if (!name || !namespace) return;

  if (action === "terminate") {
    terminatePod(name, namespace);
  } else if (action === "restart") {
    restartPod(name, namespace);
  } else if (action === "scale-up") {
    scaleUpDeployment(name, namespace);
  } else if (action === "scale-down") {
    scaleDownDeployment(name, namespace);
  }
});

refreshNowBtn.addEventListener("click", () => {
  refreshAll();
});

apiBaseInput.addEventListener("change", () => {
  apiBaseInput.value = normalizeApiBase(apiBaseInput.value) || "/chaos-controller";
  refreshAll();
});

namespaceInput.addEventListener("change", () => {
  refreshAll();
});

function startPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(refreshAll, 1000);
}

resolveDefaultApiBase();
refreshAll();
startPolling();
